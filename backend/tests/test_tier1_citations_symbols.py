"""Comprehensive tests for Tier-1 Feature B (structured citation metadata + library match)
and Feature C (0-token Symbol & Abbreviation Glossary extractor + API endpoint).
"""

from __future__ import annotations

import time
from pathlib import Path

import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.config import Settings, build_settings
from app.main import create_app
from app.parser.references import (
    _match_citation_to_library,
    _parse_citation_metadata,
    extract_paper_references,
)
from app.schemas import BlockItem, GlossaryTerm, PageSize, PaperSummary, SentenceItem
from app.services.symbols import extract_paper_symbols


def _make_summary(
    paper_id: str,
    title: str,
    filename: str = "paper.pdf",
) -> PaperSummary:
    return PaperSummary(
        id=paper_id,
        title=title,
        filename=filename,
        page_count=8,
        total_sentences=100,
        translated_sentences=0,
        revealed_sentences=0,
        created_at="2026-12-23T00:00:00Z",
        updated_at="2026-12-23T00:00:00Z",
        pdf_url=f"/data/pdfs/{filename}",
    )


def _make_sentence(
    seq_id: str,
    page_num: int,
    source_text: str,
    translated_text: str | None = None,
    block_id: str | None = None,
) -> SentenceItem:
    return SentenceItem(
        id=f"sent-{seq_id}",
        paper_id="paper-test",
        block_id=block_id or f"blk-{seq_id}",
        seq_id=seq_id,
        page_num=page_num,
        source_text=source_text,
        translated_text=translated_text,
    )


@pytest.fixture()
def isolated_client(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[Settings, TestClient]:
    for env_key in (
        "PAPERLENS_LLM_API_KEY",
        "DASHSCOPE_API_KEY",
        "PAPERLENS_LLM_PROVIDER",
        "PAPERLENS_LLM_BASE_URL",
        "PAPERLENS_LLM_MODEL",
        "PAPERLENS_LLM_AVAILABLE_MODELS",
        "PAPERLENS_LLM_KEY_FILE",
        "PAPERLENS_LLM_KEY_REF",
    ):
        monkeypatch.delenv(env_key, raising=False)

    dist_dir = tmp_path / "frontend_dist"
    dist_dir.mkdir(parents=True, exist_ok=True)
    (dist_dir / "index.html").write_text("<html><body>SPA</body></html>", encoding="utf-8")

    mock_env = tmp_path / "empty.env"
    mock_env.write_text("", encoding="utf-8")

    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "workspace_exchange",
        db_path=tmp_path / "data" / "paper_lens.db",
        frontend_dist_dir=dist_dir,
        zotero_dir=tmp_path / "zotero_unused",
        env_file=mock_env,
        host="127.0.0.1",
        port=8765,
    )
    app = create_app(settings=settings, enable_watcher=False)
    with TestClient(app) as client:
        yield settings, client


# ----------------------------------------------------------------------
# Feature B: Citation Metadata Parsing Tests
# ----------------------------------------------------------------------
class TestCitationMetadataParsing:
    def test_ieee_and_optics_express_quoted_styles(self) -> None:
        raw_straight = (
            '[1] A. B. Author and C. Author, "Multi-wavelength polarization 3D imaging," '
            "Opt. Express 34(10), 18498-18510 (2026)."
        )
        m1 = _parse_citation_metadata(raw_straight)
        assert m1["authors"] == "A. B. Author and C. Author"
        assert m1["title"] == "Multi-wavelength polarization 3D imaging"
        assert m1["venue"] == "Opt. Express 34(10), 18498-18510"
        assert m1["year"] == "2026"
        assert m1["doi"] is None
        assert m1["arxiv_id"] is None

        raw_curly = (
            "[6] L. Keselman, J. I. Woodfill, A. Grunnet-Jepsen, et al., "
            "“Intel(r) realsense(tm) stereoscopic depth cameras,” "
            "in 2017 IEEE Conference on Computer Vision and Pattern Recognition Workshops (CVPRW), "
            "(2017), pp. 1267–1276."
        )
        m2 = _parse_citation_metadata(raw_curly)
        assert m2["authors"] == "L. Keselman, J. I. Woodfill, A. Grunnet-Jepsen, et al."
        assert m2["title"] == "Intel(r) realsense(tm) stereoscopic depth cameras"
        assert m2["year"] == "2017"
        assert m2["venue"] is not None and "CVPRW" in m2["venue"]

    def test_nature_springer_mdpi_period_delimited_styles(self) -> None:
        raw_nature = (
            "[12] Author, A. et al. Broadband achromatic metalens for polarization sensing. "
            "Nat. Photonics 15, 123–130 (2021)."
        )
        m1 = _parse_citation_metadata(raw_nature)
        assert m1["authors"] == "Author, A. et al."
        assert m1["title"] == "Broadband achromatic metalens for polarization sensing"
        assert m1["venue"] == "Nat. Photonics 15, 123–130"
        assert m1["year"] == "2021"

        raw_mdpi = (
            "[3] Rothenhäusler, B.; Knoll, W. Surface plasmon microscopy. "
            "Nature 1988, 332, 615–617. [CrossRef] [PubMed]"
        )
        m2 = _parse_citation_metadata(raw_mdpi)
        assert m2["authors"] == "Rothenhäusler, B.; Knoll, W"
        assert m2["title"] == "Surface plasmon microscopy"
        assert m2["year"] == "1988"
        assert m2["venue"] is not None and "Nature" in m2["venue"]
        assert "[CrossRef]" not in (m2["venue"] or "")

    def test_doi_and_arxiv_extraction_and_cleanup(self) -> None:
        raw_doi = (
            "[4] J. Wang, J.-Y. Yang, I.M. Fazal, et al., "
            "Terabit free-space data transmission employing orbital angular momentum multiplexing, "
            "Nat. Photonics 6 (2012) 488–496, https://doi.org/10.1038/nphoton.2012.138."
        )
        m_doi = _parse_citation_metadata(raw_doi)
        assert m_doi["doi"] == "10.1038/nphoton.2012.138"
        assert m_doi["year"] == "2012"
        assert m_doi["title"] == (
            "Terabit free-space data transmission employing orbital angular momentum multiplexing"
        )
        assert m_doi["venue"] is not None and "Nat. Photonics" in m_doi["venue"]
        assert "doi.org" not in (m_doi["venue"] or "")

        raw_wrapped_doi = (
            "[1] A.M. Yao, M.J. Padgett, Orbital angular momentum: origins, behavior and applications, "
            "Adv. Opt Photon 3 (2011) 161–204, https://doi.org/10.1364/ aop.3.000161."
        )
        m_wrap = _parse_citation_metadata(raw_wrapped_doi)
        assert m_wrap["doi"] == "10.1364/aop.3.000161"
        assert m_wrap["title"] == "Orbital angular momentum: origins, behavior and applications"

        raw_arxiv = (
            '[9] J. Doe and M. Smith, "Neural polarimetric depth estimation," '
            "arXiv preprint arXiv:2401.12345v2 (2024)."
        )
        m_ax = _parse_citation_metadata(raw_arxiv)
        assert m_ax["arxiv_id"] == "2401.12345v2"
        assert m_ax["title"] == "Neural polarimetric depth estimation"
        assert m_ax["year"] == "2024"
        assert m_ax["authors"] == "J. Doe and M. Smith"

    def test_chinese_gbt_7714_style(self) -> None:
        raw_zh = "[1] 张三, 李四. 基于偏振结构光的三维重建方法[J]. 光学学报, 2023, 43(5): 0512001."
        m = _parse_citation_metadata(raw_zh)
        assert m["authors"] == "张三, 李四"
        assert m["title"] == "基于偏振结构光的三维重建方法"
        assert m["year"] == "2023"
        assert m["venue"] is not None and "光学学报" in m["venue"]

        raw_gbt_en = (
            "[2] Atwater H A. The promise of plasmonics[J]. "
            "Scientific American, 2007, 296(4): 56-63."
        )
        m_en = _parse_citation_metadata(raw_gbt_en)
        assert m_en["authors"] == "Atwater H A"
        assert m_en["title"] == "The promise of plasmonics"
        assert m_en["year"] == "2007"
        assert m_en["venue"] is not None and "Scientific American" in m_en["venue"]


# ----------------------------------------------------------------------
# Feature B: Local Library Matching Tests
# ----------------------------------------------------------------------
class TestCitationLibraryMatching:
    def test_positive_title_doi_and_negative_guards(self) -> None:
        current_id = "paper-current"
        library = [
            _make_summary(
                current_id,
                "Target enhanced and color preserved 3D reconstruction based on multi-wavelength polarization",
                "oe-34-10-18498.pdf",
            ),
            _make_summary(
                "paper-match-title",
                "Polarization structured light 3D depth image sensor for scenes with reflective surfaces",
                "huang_2023_nat_commun.pdf",
            ),
            _make_summary(
                "paper-match-doi",
                "Completely Short Title",
                "10.1038_nphoton.2012.138.pdf",
            ),
            _make_summary(
                "paper-unrelated-generic",
                "Polarization optical imaging analysis with metallic nanostructures",
                "unrelated_optical.pdf",
            ),
            _make_summary(
                "paper-similar-but-different",
                "High focusing efficiency plasmonic vortex based on archimedes spiral slot",
                "zhong_oc.pdf",
            ),
            _make_summary(
                "paper-zh",
                "基于偏振结构光的三维重建方法研究",
                "zh_paper.pdf",
            ),
        ]

        # 1. Positive title match
        cit1 = (
            '[12] X. Huang, C. Wu, X. Xu, et al., "Polarization structured light 3D depth '
            'image sensor for scenes with reflective surfaces," Nat. Commun. 14(1), 6855 (2023).'
        )
        m1 = _parse_citation_metadata(cit1)
        mid1, mtitle1 = _match_citation_to_library(m1, cit1, current_id, library)
        assert mid1 == "paper-match-title"
        assert mtitle1 == library[1].title

        # 2. Positive DOI match (filename encodes '/' as '_')
        cit2 = (
            "[4] J. Wang et al., Terabit data transmission, Nat. Photonics 6 (2012), "
            "doi: 10.1038/nphoton.2012.138."
        )
        m2 = _parse_citation_metadata(cit2)
        mid2, _ = _match_citation_to_library(m2, cit2, current_id, library)
        assert mid2 == "paper-match-doi"

        # 3. Positive Chinese title match
        cit_zh = "[1] 张三, 李四. 基于偏振结构光的三维重建方法研究[J]. 光学学报, 2023, 43(5): 0512001."
        m_zh = _parse_citation_metadata(cit_zh)
        mid_zh, _ = _match_citation_to_library(m_zh, cit_zh, current_id, library)
        assert mid_zh == "paper-zh"

        # 4. Negative check: NEVER self-match even on exact title
        cit_self = (
            '[1] A. Author, "Target enhanced and color preserved 3D reconstruction based on '
            'multi-wavelength polarization," Opt. Express 34(10), 18498 (2026).'
        )
        m_self = _parse_citation_metadata(cit_self)
        mid_self, mtitle_self = _match_citation_to_library(m_self, cit_self, current_id, library)
        assert mid_self is None
        assert mtitle_self is None

        # 5. Negative check: unrelated paper sharing generic words ("polarization", "optical", "imaging")
        cit_generic = (
            '[17] C. Akerlind et al., "Optical polarization imaging for background camouflage," '
            "SPIE 10432, 1043204 (2017)."
        )
        m_gen = _parse_citation_metadata(cit_generic)
        mid_gen, _ = _match_citation_to_library(m_gen, cit_generic, current_id, library)
        assert mid_gen is None

        # 6. Negative check: similar domain title that is a distinct paper
        cit_distinct = (
            '[34] Y. Zhong et al., "Efficient surface plasmonic vortex based on multi-arm '
            'Archimedes-spiral slot," J. Phys. D 58, 115107 (2025).'
        )
        m_dist = _parse_citation_metadata(cit_distinct)
        mid_dist, _ = _match_citation_to_library(m_dist, cit_distinct, current_id, library)
        assert mid_dist is None

    def test_extract_paper_references_populates_structured_fields_and_preserves_raw_text(self) -> None:
        raw_cit = (
            '[1] X. Huang, C. Wu, "Polarization structured light 3D depth image sensor '
            'for scenes with reflective surfaces," Nat. Commun. 14(1), 6855 (2023), '
            "https://doi.org/10.1038/s41467-023-42590-y."
        )
        blocks = [
            BlockItem(
                id="b1",
                paper_id="p-cur",
                page_num=2,
                block_index=0,
                block_type="heading",
                bbox=[50, 100, 200, 120],
                source_text="References",
            ),
            BlockItem(
                id="b2",
                paper_id="p-cur",
                page_num=2,
                block_index=1,
                block_type="text",
                bbox=[50, 130, 500, 160],
                source_text=raw_cit,
            ),
        ]
        library = [
            _make_summary("p-cur", "Current Paper"),
            _make_summary(
                "p-target",
                "Polarization structured light 3D depth image sensor for scenes with reflective surfaces",
                "nat_commun_2023.pdf",
            ),
        ]

        # Default (library_papers=None) remains backward-compatible
        refs_no_lib = extract_paper_references("p-cur", None, blocks, [], {"2": PageSize(width=612, height=792)})
        assert len(refs_no_lib.citations) == 1
        c0 = refs_no_lib.citations[0]
        assert c0.text == raw_cit
        assert c0.title == "Polarization structured light 3D depth image sensor for scenes with reflective surfaces"
        assert c0.authors == "X. Huang, C. Wu"
        assert c0.year == "2023"
        assert c0.doi == "10.1038/s41467-023-42590-y"
        assert c0.matched_paper_id is None

        # With library_papers supplied, matched_paper_id & matched_paper_title populate
        refs_with_lib = extract_paper_references(
            "p-cur", None, blocks, [], {"2": PageSize(width=612, height=792)}, library_papers=library
        )
        c1 = refs_with_lib.citations[0]
        assert c1.text == raw_cit
        assert c1.matched_paper_id == "p-target"
        assert c1.matched_paper_title == library[1].title


# ----------------------------------------------------------------------
# Feature C: 0-Token Symbol & Abbreviation Glossary Tests
# ----------------------------------------------------------------------
class TestSymbolGlossaryExtractor:
    def test_optics_acronyms_symbols_chinese_defs_and_false_positive_rejection(self) -> None:
        sentences = [
            _make_sentence(
                "S001",
                1,
                "To mitigate spectral variations, we employ the Degree of Linear Polarization (DoLP) "
                "and Angle of Polarization (AoP) for three-dimensional (3D) imaging.",
                "为了缓解光谱变化，我们采用线偏振度（DoLP）和偏振角（AoP）进行三维（3D）成像。",
            ),
            _make_sentence(
                "S002",
                1,
                "We exploit the wavelength response to estimate root-mean-square (RMS) roughness "
                "across the region of interest (ROI) in high-dynamic-range (HDR) scenes (2025).",
                "我们利用波长响应来估计高动态范围（HDR）场景中感兴趣区域（ROI）的均方根（RMS）粗糙度。",
            ),
            _make_sentence(
                "S003",
                2,
                "In extended reality (xR) devices, Time-of-Flight (ToF) sensors replace visible lasers "
                "(e.g., red lasers at 650 (nm) and 10 (mW), see Fig. 1 and Eq. 2, panels (a) and (b)).",
                "在扩展现实（xR）设备中，飞行时间（ToF）传感器替代了可见光激光器。",
            ),
            _make_sentence(
                "S004",
                2,
                "Our setup integrates a charge-coupled device (CCD), a spatial light modulator (SLM), "
                "and a near-infrared (NIR) source; SNR (signal-to-noise ratio) improves by 12 (dB) at 60 (Hz) "
                "over a wide field of view (FOV) with a narrow point spread function (PSF).",
                "我们的系统集成了电荷耦合器件（CCD）、空间光调制器（SLM）和近红外（NIR）光源。",
            ),
            _make_sentence(
                "S005",
                3,
                "Quantitative polarization requires the four-element Stokes vector [18], denoted as S, "
                "and the Mueller matrix is represented by M, while parts (I), (II), and (IV) summarize setups (mm).",
                "定量偏振表征需要使用四元素斯托克斯矢量 [18]（记为 S），其中，M 表示穆勒矩阵。",
            ),
            _make_sentence(
                "S006",
                3,
                "Let the incident Stokes vector be denoted as S_in, and the outgoing Stokes vector as S_out.",
                "设入射斯托克斯矢量为 S_in，出射斯托克斯矢量为 S_out。",
            ),
            _make_sentence(
                "S007",
                3,
                "Let the beam entering the lens be denoted as Sin, and the reflected state as Sout.",
                "设进入透镜的光束为 Sin，反射态为 Sout。",
            ),
            _make_sentence(
                "S008",
                4,
                "where λ is the incident wavelength and φ denotes the phase retardation; "
                "here f represents the scattering coefficient (i.e., surface scattering).",
                "其中 λ 为入射波长，φ 表示相位延迟；这里 f 表示散射系数。",
            ),
            _make_sentence(
                "S009",
                4,
                # Stop-words should NEVER be extracted as symbols
                "where a is large, in is small, to denotes direction, and we represents our group; "
                "later DoLP and DoLP measurements confirm RMS stability with a convolutional neural network (CNN) "
                "and multilayer perceptron (MLP) on a complementary metal-oxide-semiconductor (CMOS) liquid crystal display (LCD).",
                None,
            ),
        ]

        glossary = [
            GlossaryTerm(en="SLM", zh="空间光调制器", category="optics"),
            GlossaryTerm(en="point spread function", zh="点扩散函数", category="optics"),
        ]

        t0 = time.perf_counter()
        resp = extract_paper_symbols("paper-test", sentences, glossary)
        elapsed_ms = (time.perf_counter() - t0) * 1000

        assert resp.paper_id == "paper-test"
        assert elapsed_ms < 250.0  # Generous CI ceiling; typically < 5 ms

        by_sym = {item.symbol: item for item in resp.items}

        # Verify expected acronyms & smart phrase trimming
        expected_acronyms = {
            "DoLP": ("Degree of Linear Polarization", "线偏振度"),
            "AoP": ("Angle of Polarization", "偏振角"),
            "3D": ("three-dimensional", "三维"),
            "RMS": ("root-mean-square", "均方根"),
            "ROI": ("region of interest", "感兴趣区域"),
            "HDR": ("high-dynamic-range", "高动态范围"),
            "xR": ("extended reality", "扩展现实"),
            "ToF": ("Time-of-Flight", "飞行时间"),
            "CCD": ("charge-coupled device", "电荷耦合器件"),
            "SLM": ("spatial light modulator", "空间光调制器"),
            "NIR": ("near-infrared", "近红外"),
            "SNR": ("signal-to-noise ratio", None),
            "FOV": ("field of view", None),
            "PSF": ("point spread function", "点扩散函数"),
            "CNN": ("convolutional neural network", None),
            "MLP": ("multilayer perceptron", None),
            "CMOS": ("complementary metal-oxide-semiconductor", None),
            "LCD": ("liquid crystal display", None),
        }
        for acr, (expected_en, expected_zh) in expected_acronyms.items():
            assert acr in by_sym, f"Missing expected acronym {acr}; found {sorted(by_sym)}"
            item = by_sym[acr]
            assert item.category == "acronym"
            assert item.definition_en.lower() == expected_en.lower()
            if expected_zh is not None:
                assert item.definition_zh == expected_zh

        # Verify expected math / physical symbols
        for sym in ("S", "M", "S_in", "S_out", "Sin", "Sout", "λ", "φ", "f"):
            assert sym in by_sym, f"Missing expected symbol {sym}; found {sorted(by_sym)}"
            assert by_sym[sym].category == "symbol"

        assert by_sym["S"].definition_zh == "四元素斯托克斯矢量"
        assert by_sym["M"].definition_zh == "穆勒矩阵"
        assert by_sym["λ"].definition_en == "incident wavelength"
        assert by_sym["φ"].definition_en == "phase retardation"
        assert by_sym["f"].definition_en == "scattering coefficient"
        assert by_sym["f"].definition_zh == "散射系数"

        # Verify occurrence counts (DoLP appears 3 times across S001 + S009)
        assert by_sym["DoLP"].occurrence_count == 3
        assert by_sym["DoLP"].first_page == 1
        assert by_sym["DoLP"].first_seq_id == "S001"

        # Verify false positives are REJECTED
        for forbidden in ("2025", "e.g.", "i.e.", "nm", "mm", "mW", "dB", "Hz", "I", "II", "IV", "a", "b", "in", "to", "we", "Fig", "Eq"):
            assert forbidden not in by_sym, f"Unexpected false positive {forbidden!r}"

        # Verify counts and ordering (sorted by first_page, then first_seq_id)
        assert resp.acronym_count == sum(1 for it in resp.items if it.category == "acronym")
        assert resp.symbol_count == sum(1 for it in resp.items if it.category == "symbol")
        assert resp.acronym_count + resp.symbol_count == len(resp.items)
        pages = [it.first_page for it in resp.items]
        assert pages == sorted(pages)
        assert all(len(it.evidence_en) <= 240 for it in resp.items)


# ----------------------------------------------------------------------
# End-to-end API Tests: GET /api/papers/{id}/symbols & /references
# ----------------------------------------------------------------------
def test_symbols_and_enriched_references_endpoints(
    isolated_client: tuple[Settings, TestClient],
    tmp_path: Path,
) -> None:
    _, client = isolated_client

    # Paper 1: target paper in library to verify local citation library matching
    target_pdf = tmp_path / "target_polarimetric.pdf"
    with pymupdf.open() as doc:
        doc.set_metadata(
            {
                "title": "Polarization structured light 3D depth image sensor for scenes with reflective surfaces"
            }
        )
        p = doc.new_page(width=612, height=792)
        p.insert_text(
            (54, 70),
            "Polarization structured light 3D depth image sensor",
            fontsize=15,
            fontname="hebo",
        )
        p.insert_text(
            (54, 90),
            "for scenes with reflective surfaces",
            fontsize=15,
            fontname="hebo",
        )
        p.insert_text((54, 125), "1. Introduction", fontsize=12, fontname="hebo")
        p.insert_text((54, 150), "This paper demonstrates polarimetric depth sensing.", fontsize=10.5)
        doc.save(str(target_pdf))

    r1 = client.post(
        "/api/papers/upload",
        files={"file": (target_pdf.name, target_pdf.read_bytes(), "application/pdf")},
    )
    assert r1.status_code == 200
    target_paper_id = r1.json()["paper"]["id"]

    # Paper 2: main paper with acronyms, symbols, and References citing Paper 1
    main_pdf = tmp_path / "main_optics.pdf"
    with pymupdf.open() as doc:
        p1 = doc.new_page(width=612, height=792)
        p1.insert_text((54, 65), "Multi-Wavelength Polarization 3D Reconstruction", fontsize=16, fontname="hebo")
        p1.insert_text((54, 105), "1. Introduction", fontsize=12, fontname="hebo")
        p1.insert_text(
            (54, 130),
            "We employ the Degree of Linear Polarization (DoLP) and Time-of-Flight (ToF) imaging.",
            fontsize=10.5,
        )
        p1.insert_text(
            (54, 155),
            "The four-element Stokes vector, denoted as S, is transformed by a matrix,",
            fontsize=10.5,
        )
        p1.insert_text(
            (54, 172),
            "where M represents the Mueller matrix and f is the scattering coefficient.",
            fontsize=10.5,
        )
        p2 = doc.new_page(width=612, height=792)
        p2.insert_text((54, 70), "References", fontsize=13, fontname="hebo")
        p2.insert_text(
            (54, 100),
            '[1] X. Huang, C. Wu, "Polarization structured light 3D depth image sensor',
            fontsize=9.5,
        )
        p2.insert_text(
            (68, 114),
            'for scenes with reflective surfaces," Nat. Commun. 14(1), 6855 (2023),',
            fontsize=9.5,
        )
        p2.insert_text(
            (68, 128),
            "https://doi.org/10.1038/s41467-023-42590-y.",
            fontsize=9.5,
        )
        p2.insert_text(
            (54, 152),
            '[2] J. Doe, "Reference-only acronym False Positive Test (FPT)," Opt. Lett. 49, 10 (2024).',
            fontsize=9.5,
        )
        doc.save(str(main_pdf))

    r2 = client.post(
        "/api/papers/upload",
        files={"file": (main_pdf.name, main_pdf.read_bytes(), "application/pdf")},
    )
    assert r2.status_code == 200
    main_paper_id = r2.json()["paper"]["id"]

    # Add Chinese translation to the defining sentence so definition_zh extraction is verified via API
    detail = client.get(f"/api/papers/{main_paper_id}").json()
    dolp_sent = next(s for s in detail["sentences"] if "DoLP" in s["source_text"])
    patch_resp = client.patch(
        f"/api/papers/{main_paper_id}/sentences/{dolp_sent['seq_id']}",
        json={"translated_text": "我们采用线偏振度（DoLP）和飞行时间（ToF）成像。"},
    )
    assert patch_resp.status_code == 200

    # 1. GET /api/papers/{id}/symbols
    sym_resp = client.get(f"/api/papers/{main_paper_id}/symbols")
    assert sym_resp.status_code == 200, sym_resp.text
    payload = sym_resp.json()
    assert payload["paper_id"] == main_paper_id
    by_sym = {item["symbol"]: item for item in payload["items"]}
    assert "DoLP" in by_sym
    assert by_sym["DoLP"]["definition_en"] == "Degree of Linear Polarization"
    assert by_sym["DoLP"]["definition_zh"] == "线偏振度"
    assert "ToF" in by_sym
    assert by_sym["ToF"]["definition_zh"] == "飞行时间"
    assert "S" in by_sym and by_sym["S"]["category"] == "symbol"
    assert "M" in by_sym and by_sym["M"]["definition_en"] == "Mueller matrix"
    assert "f" in by_sym and by_sym["f"]["definition_en"] == "scattering coefficient"
    # References section acronyms MUST be excluded by body_sentences
    assert "FPT" not in by_sym

    # 404 on missing paper
    assert client.get("/api/papers/does-not-exist/symbols").status_code == 404

    # 2. GET /api/papers/{id}/references returns structured metadata
    refs_resp = client.get(f"/api/papers/{main_paper_id}/references")
    assert refs_resp.status_code == 200, refs_resp.text
    citations = refs_resp.json()["citations"]
    assert len(citations) >= 1
    c1 = next(c for c in citations if c["label"] == "1")
    assert c1["title"] == "Polarization structured light 3D depth image sensor for scenes with reflective surfaces"
    assert c1["authors"] == "X. Huang, C. Wu"
    assert c1["year"] == "2023"
    assert c1["doi"] == "10.1038/s41467-023-42590-y"
    assert c1["matched_paper_id"] == target_paper_id
    assert c1["matched_paper_title"] == (
        "Polarization structured light 3D depth image sensor for scenes with reflective surfaces"
    )
