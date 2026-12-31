"""Read-only academic literature search via official OpenAlex and arXiv APIs."""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from typing import Any, Literal
from urllib.parse import urljoin, urlparse

import httpx

AcademicSource = Literal["auto", "openalex", "arxiv"]

OPENALEX_ENDPOINT = "https://api.openalex.org/works"
ARXIV_ENDPOINT = "https://export.arxiv.org/api/query"
ALLOWED_ACADEMIC_HOSTS: frozenset[str] = frozenset({"api.openalex.org", "export.arxiv.org"})
USER_AGENT = "PaperLens-AcademicReader/1.0"
SEARCH_TIMEOUT = httpx.Timeout(8.0, connect=4.0)
MAX_RESULTS_LIMIT = 8
MAX_REDIRECT_HOPS = 1
_REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})
_ATOM_NS = {"atom": "http://www.w3.org/2005/Atom"}

_DOI_RE = re.compile(
    r"(?:https?://(?:dx\.)?doi\.org/|doi:\s*)?(10\.\d{4,9}/[^\s\"'<>]+)",
    re.I,
)
_ARXIV_ID_STRICT_RE = re.compile(
    r"^\s*(?:https?://arxiv\.org/(?:abs|pdf)/)?(?:arxiv:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?\s*$",
    re.I,
)
_ARXIV_ID_PREFIXED_RE = re.compile(
    r"\barxiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?)\b",
    re.I,
)
_ARXIV_ID_IN_URL_RE = re.compile(
    r"arxiv\.org/(?:abs|pdf)/(\d{4}\.\d{4,5}(?:v\d+)?)",
    re.I,
)


@dataclass
class AcademicPaper:
    title: str
    authors: list[str]
    year: int | None
    venue: str
    abstract: str
    link: str
    source: Literal["openalex", "arxiv"]
    cited_by_count: int | None = None
    doi: str = ""
    arxiv_id: str = ""


@dataclass
class AcademicSearchResult:
    query: str
    source_mode: AcademicSource
    papers: list[AcademicPaper] = field(default_factory=list)
    sources_used: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


def _clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def normalize_title(title: str) -> str:
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", (title or "").casefold())


def extract_arxiv_id(query: str) -> str | None:
    raw = (query or "").strip()
    if not raw:
        return None
    for pattern in (_ARXIV_ID_STRICT_RE, _ARXIV_ID_PREFIXED_RE, _ARXIV_ID_IN_URL_RE):
        match = pattern.search(raw)
        if match:
            return match.group(1)
    return None


def extract_doi(query: str) -> str | None:
    raw = (query or "").strip()
    if not raw:
        return None
    match = _DOI_RE.search(raw)
    if not match:
        return None
    return match.group(1).rstrip(".,;)]}")


def reconstruct_openalex_abstract(inverted_index: Any) -> str:
    if not isinstance(inverted_index, dict) or not inverted_index:
        return ""
    pairs: list[tuple[int, str]] = []
    for word, positions in inverted_index.items():
        if not isinstance(word, str) or not isinstance(positions, list):
            continue
        for pos in positions:
            if isinstance(pos, int) and not isinstance(pos, bool) and pos >= 0:
                pairs.append((pos, word))
    if not pairs:
        return ""
    pairs.sort(key=lambda item: item[0])
    return _clean_text(" ".join(word for _, word in pairs))


def _is_allowed_https_url(url: str) -> bool:
    parsed = urlparse(url)
    if parsed.scheme != "https":
        return False
    if parsed.username is not None or parsed.password is not None:
        return False
    if parsed.port not in (None, 443):
        return False
    host = (parsed.hostname or "").lower()
    return host in ALLOWED_ACADEMIC_HOSTS


async def _safe_get(
    client: httpx.AsyncClient,
    url: str,
    *,
    params: dict[str, Any] | None = None,
) -> httpx.Response:
    """Perform HTTPS GET strictly limited to whitelisted official academic hosts."""
    if not _is_allowed_https_url(url):
        raise ValueError("拒绝访问非白名单学术主机。")

    current_url = url
    current_params = params
    for hop in range(MAX_REDIRECT_HOPS + 1):
        response = await client.get(
            current_url,
            params=current_params,
            follow_redirects=False,
        )
        if response.status_code not in _REDIRECT_STATUSES:
            return response

        location = (response.headers.get("location") or "").strip()
        if not location:
            raise ValueError("学术接口返回无效重定向（缺少 Location）。")
        next_url = urljoin(current_url, location)
        if not _is_allowed_https_url(next_url):
            raise ValueError("已拒绝跳转至非白名单或非 HTTPS 主机。")
        if hop >= MAX_REDIRECT_HOPS:
            raise ValueError("学术接口重定向次数超过上限（1 次）。")
        current_url = next_url
        current_params = None

    raise ValueError("学术接口重定向异常。")


def _parse_openalex_work(item: dict[str, Any]) -> AcademicPaper | None:
    title = _clean_text(str(item.get("display_name") or item.get("title") or ""))
    if not title:
        return None

    authors: list[str] = []
    authorships = item.get("authorships")
    if isinstance(authorships, list):
        for entry in authorships:
            if not isinstance(entry, dict):
                continue
            author = entry.get("author")
            if isinstance(author, dict):
                name = _clean_text(str(author.get("display_name") or ""))
                if name:
                    authors.append(name)

    year_val = item.get("publication_year")
    year = year_val if isinstance(year_val, int) and not isinstance(year_val, bool) else None

    venue = ""
    primary_loc = item.get("primary_location")
    landing_url = ""
    if isinstance(primary_loc, dict):
        src = primary_loc.get("source")
        if isinstance(src, dict):
            venue = _clean_text(str(src.get("display_name") or ""))
        landing_url = _clean_text(str(primary_loc.get("landing_page_url") or ""))

    doi_raw = _clean_text(str(item.get("doi") or ""))
    doi = doi_raw
    link = doi_raw or landing_url or _clean_text(str(item.get("id") or ""))

    cited_raw = item.get("cited_by_count")
    cited = cited_raw if isinstance(cited_raw, int) and not isinstance(cited_raw, bool) else None

    abstract = reconstruct_openalex_abstract(item.get("abstract_inverted_index"))
    return AcademicPaper(
        title=title,
        authors=authors,
        year=year,
        venue=venue,
        abstract=abstract,
        link=link,
        source="openalex",
        cited_by_count=cited,
        doi=doi,
    )


def parse_openalex_response(payload: Any) -> list[AcademicPaper]:
    if not isinstance(payload, dict):
        return []
    results = payload.get("results")
    if not isinstance(results, list):
        return []
    papers: list[AcademicPaper] = []
    for item in results:
        if isinstance(item, dict):
            parsed = _parse_openalex_work(item)
            if parsed is not None:
                papers.append(parsed)
    return papers


def parse_arxiv_atom(xml_text: str) -> list[AcademicPaper]:
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return []

    papers: list[AcademicPaper] = []
    for entry in root.findall("atom:entry", _ATOM_NS):
        title = _clean_text(entry.findtext("atom:title", default="", namespaces=_ATOM_NS))
        if not title:
            continue

        authors: list[str] = []
        for author_el in entry.findall("atom:author", _ATOM_NS):
            name = _clean_text(author_el.findtext("atom:name", default="", namespaces=_ATOM_NS))
            if name:
                authors.append(name)

        published = _clean_text(entry.findtext("atom:published", default="", namespaces=_ATOM_NS))
        year: int | None = None
        if len(published) >= 4 and published[:4].isdigit():
            year = int(published[:4])

        abstract = _clean_text(entry.findtext("atom:summary", default="", namespaces=_ATOM_NS))
        raw_id = _clean_text(entry.findtext("atom:id", default="", namespaces=_ATOM_NS))
        arxiv_id = ""
        id_match = _ARXIV_ID_IN_URL_RE.search(raw_id)
        if id_match:
            arxiv_id = id_match.group(1)

        link = ""
        for link_el in entry.findall("atom:link", _ATOM_NS):
            rel = (link_el.attrib.get("rel") or "").lower()
            href = _clean_text(link_el.attrib.get("href") or "")
            if rel == "alternate" and href:
                link = href
                break
        if arxiv_id:
            link = f"https://arxiv.org/abs/{arxiv_id}"
        elif not link:
            link = raw_id

        papers.append(
            AcademicPaper(
                title=title,
                authors=authors,
                year=year,
                venue="arXiv",
                abstract=abstract,
                link=link,
                source="arxiv",
                arxiv_id=arxiv_id,
            )
        )
    return papers


async def _fetch_openalex(
    client: httpx.AsyncClient,
    query: str,
    *,
    limit: int,
) -> tuple[list[AcademicPaper], str | None]:
    doi = extract_doi(query)
    if doi:
        params: dict[str, Any] = {
            "filter": f"doi:https://doi.org/{doi}",
            "per-page": limit,
        }
    else:
        params = {
            "search": query,
            "per-page": limit,
        }
    try:
        resp = await _safe_get(client, OPENALEX_ENDPOINT, params=params)
        if resp.status_code >= 400:
            return [], f"OpenAlex 接口返回 HTTP {resp.status_code}"
        data = resp.json()
        return parse_openalex_response(data)[:limit], None
    except httpx.TimeoutException:
        return [], "OpenAlex 检索超时（超过 8 秒）"
    except ValueError as exc:
        return [], f"OpenAlex 安全或解析异常：{exc}"
    except httpx.HTTPError:
        return [], "OpenAlex 网络连接失败"


async def _fetch_arxiv(
    client: httpx.AsyncClient,
    query: str,
    *,
    limit: int,
) -> tuple[list[AcademicPaper], str | None]:
    arxiv_id = extract_arxiv_id(query)
    if arxiv_id:
        params: dict[str, Any] = {
            "id_list": arxiv_id,
            "max_results": limit,
        }
    else:
        params = {
            "search_query": f"all:{query}",
            "start": 0,
            "max_results": limit,
            "sortBy": "relevance",
        }
    try:
        resp = await _safe_get(client, ARXIV_ENDPOINT, params=params)
        if resp.status_code >= 400:
            return [], f"arXiv 接口返回 HTTP {resp.status_code}"
        return parse_arxiv_atom(resp.text)[:limit], None
    except httpx.TimeoutException:
        return [], "arXiv 检索超时（超过 8 秒）"
    except ValueError as exc:
        return [], f"arXiv 安全或解析异常：{exc}"
    except httpx.HTTPError:
        return [], "arXiv 网络连接失败"


def _dedupe_append(
    target: list[AcademicPaper],
    seen_titles: set[str],
    incoming: list[AcademicPaper],
    *,
    limit: int,
) -> None:
    for paper in incoming:
        if len(target) >= limit:
            break
        key = normalize_title(paper.title)
        if key and key in seen_titles:
            continue
        if key:
            seen_titles.add(key)
        target.append(paper)


async def search_academic_literature(
    query: str,
    *,
    source: AcademicSource = "auto",
    limit: int = 5,
    client: httpx.AsyncClient | None = None,
) -> AcademicSearchResult:
    cleaned_query = _clean_text(query)
    clamped_limit = max(1, min(MAX_RESULTS_LIMIT, limit))
    result = AcademicSearchResult(query=cleaned_query, source_mode=source)
    if not cleaned_query:
        result.errors.append("检索词不能为空。")
        return result

    async def _run(http_client: httpx.AsyncClient) -> None:
        seen_titles: set[str] = set()
        if source == "openalex":
            papers, err = await _fetch_openalex(http_client, cleaned_query, limit=clamped_limit)
            result.sources_used.append("OpenAlex")
            if err:
                result.errors.append(err)
            _dedupe_append(result.papers, seen_titles, papers, limit=clamped_limit)
            return

        if source == "arxiv":
            papers, err = await _fetch_arxiv(http_client, cleaned_query, limit=clamped_limit)
            result.sources_used.append("arXiv")
            if err:
                result.errors.append(err)
            _dedupe_append(result.papers, seen_titles, papers, limit=clamped_limit)
            return

        # "auto" mode: direct arXiv lookup if query specifies an arXiv ID
        if extract_arxiv_id(cleaned_query):
            papers, err = await _fetch_arxiv(http_client, cleaned_query, limit=clamped_limit)
            result.sources_used.append("arXiv")
            if err:
                result.errors.append(err)
            _dedupe_append(result.papers, seen_titles, papers, limit=clamped_limit)
            return

        oa_papers, oa_err = await _fetch_openalex(http_client, cleaned_query, limit=clamped_limit)
        result.sources_used.append("OpenAlex")
        if oa_err:
            result.errors.append(oa_err)
        _dedupe_append(result.papers, seen_titles, oa_papers, limit=clamped_limit)

        if len(result.papers) < 3 and len(result.papers) < clamped_limit:
            need = clamped_limit - len(result.papers)
            ax_papers, ax_err = await _fetch_arxiv(http_client, cleaned_query, limit=max(need, 3))
            result.sources_used.append("arXiv")
            if ax_err:
                result.errors.append(ax_err)
            _dedupe_append(result.papers, seen_titles, ax_papers, limit=clamped_limit)

    if client is not None:
        await _run(client)
        return result

    async with httpx.AsyncClient(
        timeout=SEARCH_TIMEOUT,
        follow_redirects=False,
        headers={"User-Agent": USER_AGENT},
    ) as managed_client:
        await _run(managed_client)
    return result


def format_academic_results(result: AcademicSearchResult) -> str:
    if not result.papers:
        if result.errors:
            return (
                f"外部学术检索「{result.query}」暂时失败："
                + "；".join(result.errors)
                + "。请告知用户外部检索暂不可用，或建议稍后重试。"
            )
        return (
            f"外部学术检索「{result.query}」（来源：{' / '.join(result.sources_used) or result.source_mode}）"
            "未找到匹配文献。可尝试英文标题、作者姓氏或 DOI 重新检索。"
        )

    src_label = " / ".join(result.sources_used) if result.sources_used else result.source_mode
    header = (
        f"【外部学术检索结果：「{result.query}」| 来源：{src_label} | 共返回 {len(result.papers)} 篇】"
    )
    lines = [header]
    if result.errors:
        lines.append("（部分来源降级：" + "；".join(result.errors) + "）")

    for idx, paper in enumerate(result.papers, start=1):
        author_text = "未知作者"
        if paper.authors:
            shown = paper.authors[:5]
            author_text = ", ".join(shown) + (" 等" if len(paper.authors) > 5 else "")
        meta_parts = [f"作者：{author_text}"]
        if paper.year is not None:
            meta_parts.append(f"年份：{paper.year}")
        if paper.venue:
            meta_parts.append(f"期刊/来源：{paper.venue}")
        if paper.cited_by_count is not None:
            meta_parts.append(f"引用：{paper.cited_by_count}")
        if paper.arxiv_id:
            meta_parts.append(f"arXiv: {paper.arxiv_id}")
        lines.append(f"{idx}. 《{paper.title}》 | " + " | ".join(meta_parts))
        if paper.link:
            lines.append(f"   链接：{paper.link}")
        if paper.abstract:
            snippet = paper.abstract[:420] + ("…" if len(paper.abstract) > 420 else "")
            lines.append(f"   摘要：{snippet}")
    return "\n".join(lines)
