"""Application configuration, filesystem path resolution, and secure server-side LLM config."""

from __future__ import annotations

import ipaddress
import os
import re
from dataclasses import dataclass
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ENV_FILE = PROJECT_ROOT / "backend" / ".env"
DEFAULT_LLM_PROVIDER = "阿里云百炼 (DashScope)"


def is_loopback_host(host: str) -> bool:
    """Return True if host refers exclusively to a local loopback interface."""
    normalized = host.strip().lower()
    if normalized.startswith("[") and normalized.endswith("]"):
        normalized = normalized[1:-1]
    if normalized in {"localhost", "localhost."}:
        return True
    try:
        return ipaddress.ip_address(normalized).is_loopback
    except ValueError:
        return False


@dataclass(frozen=True)
class Settings:
    """Runtime paths and server settings for PaperLens."""

    project_root: Path
    data_dir: Path
    db_path: Path
    pdfs_dir: Path
    translated_pdfs_dir: Path
    figures_dir: Path
    samples_dir: Path
    tmp_dir: Path
    exchange_dir: Path
    to_translate_dir: Path
    translated_dir: Path
    frontend_dist_dir: Path
    zotero_dir: Path
    env_file: Path
    host: str
    port: int

    @property
    def lan_mode(self) -> bool:
        return not is_loopback_host(self.host)

    def ensure_directories(self) -> None:
        """Create required runtime directories if missing."""
        for directory in (
            self.data_dir,
            self.db_path.parent,
            self.pdfs_dir,
            self.translated_pdfs_dir,
            self.figures_dir,
            self.samples_dir,
            self.tmp_dir,
            self.exchange_dir,
            self.to_translate_dir,
            self.translated_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)


@dataclass(frozen=True)
class ServerLlmConfig:
    """Server-side LLM defaults resolved from env / backend/.env / external key-ref file.

    ``api_key`` must never be logged or returned in HTTP responses; expose ``key_masked`` only.
    """

    provider_label: str
    base_url: str
    default_model: str
    available_models: list[str]
    api_key: str | None
    key_source: str | None
    asr_model: str = "qwen3-asr-flash"

    @property
    def configured(self) -> bool:
        return bool(self.base_url and self.default_model and self.api_key)

    @property
    def key_masked(self) -> str | None:
        return mask_api_key(self.api_key) if self.api_key else None


def mask_api_key(key: str) -> str:
    """Return a safe masked representation of an API key (e.g. sk-ws-****vAOA)."""
    cleaned = key.strip()
    if len(cleaned) <= 4:
        return "****"
    if len(cleaned) <= 10:
        return f"{cleaned[:2]}****{cleaned[-2:]}"
    return f"{cleaned[:6]}****{cleaned[-4:]}"


def _strip_quotes(value: str) -> str:
    trimmed = value.strip()
    if len(trimmed) >= 2 and trimmed[0] == trimmed[-1] and trimmed[0] in ('"', "'"):
        return trimmed[1:-1]
    return trimmed


def _parse_dotenv_file(env_path: Path) -> dict[str, str]:
    """Read a simple KEY=VALUE .env file without external dependencies."""
    if not env_path.is_file():
        return {}
    result: dict[str, str] = {}
    try:
        raw_text = env_path.read_text(encoding="utf-8-sig")
    except OSError:
        return {}
    for raw_line in raw_text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key_clean = key.strip()
        if not key_clean:
            continue
        result[key_clean] = _strip_quotes(value)
    return result


def _read_yaml_key_ref(key_file: Path, key_ref: str) -> str | None:
    """Read a single ``KEY_REF: value`` entry read-only from a YAML credentials file."""
    if not key_file.is_file() or not key_ref.strip():
        return None
    pattern = re.compile(rf"^\s*{re.escape(key_ref.strip())}\s*:\s*(.+?)\s*$")
    try:
        raw_text = key_file.read_text(encoding="utf-8-sig")
    except OSError:
        return None
    for line in raw_text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        match = pattern.match(line)
        if not match:
            continue
        val_raw = match.group(1).strip()
        if not val_raw:
            continue
        # Handle quoted value cleanly; otherwise strip inline ' # comment'
        if val_raw[0] in ('"', "'"):
            quote_char = val_raw[0]
            end_idx = val_raw.find(quote_char, 1)
            value = val_raw[1:end_idx] if end_idx != -1 else val_raw.strip(quote_char)
        else:
            value = re.split(r"\s+#", val_raw, maxsplit=1)[0].strip()
        if value:
            return value
    return None


def load_server_llm_config(env_file: Path | None = None) -> ServerLlmConfig:
    """Resolve server-side LLM configuration from env vars, backend/.env, and YAML key-ref pointer."""
    resolved_env = (env_file or DEFAULT_ENV_FILE).resolve()
    file_vars = _parse_dotenv_file(resolved_env)

    def get_val(name: str, default: str = "") -> str:
        env_v = os.getenv(name)
        if env_v is not None and env_v.strip():
            return env_v.strip()
        return file_vars.get(name, default).strip()

    provider_label = get_val("PAPERLENS_LLM_PROVIDER", DEFAULT_LLM_PROVIDER) or DEFAULT_LLM_PROVIDER
    base_url = get_val("PAPERLENS_LLM_BASE_URL", "")
    default_model = get_val("PAPERLENS_LLM_MODEL", "")
    asr_model = get_val("PAPERLENS_ASR_MODEL", "qwen3-asr-flash") or "qwen3-asr-flash"
    models_raw = get_val("PAPERLENS_LLM_AVAILABLE_MODELS", "")

    available_models: list[str] = []
    for item in models_raw.split(","):
        cleaned = item.strip()
        if cleaned and cleaned not in available_models:
            available_models.append(cleaned)
    if default_model and default_model not in available_models:
        available_models.insert(0, default_model)
    if not default_model and available_models:
        default_model = available_models[0]

    api_key: str | None = None
    key_source: str | None = None

    direct_env_key = os.getenv("PAPERLENS_LLM_API_KEY", "").strip()
    if direct_env_key:
        api_key = direct_env_key
        key_source = "env:PAPERLENS_LLM_API_KEY"
    elif file_vars.get("PAPERLENS_LLM_API_KEY", "").strip():
        api_key = file_vars["PAPERLENS_LLM_API_KEY"].strip()
        key_source = f"{resolved_env.name}:PAPERLENS_LLM_API_KEY"
    elif os.getenv("DASHSCOPE_API_KEY", "").strip():
        api_key = os.getenv("DASHSCOPE_API_KEY", "").strip()
        key_source = "env:DASHSCOPE_API_KEY"
    else:
        key_file_raw = get_val("PAPERLENS_LLM_KEY_FILE", "")
        key_ref = get_val("PAPERLENS_LLM_KEY_REF", "DASHSCOPE_API_KEY")
        if key_file_raw and key_ref:
            key_file_path = Path(key_file_raw).expanduser()
            resolved_key = _read_yaml_key_ref(key_file_path, key_ref)
            if resolved_key:
                api_key = resolved_key
                key_source = f"{key_file_path} ({key_ref})"

    return ServerLlmConfig(
        provider_label=provider_label,
        base_url=base_url,
        default_model=default_model,
        available_models=available_models,
        api_key=api_key,
        key_source=key_source,
        asr_model=asr_model,
    )


def load_server_auth_password(env_file: Path | None = None) -> str | None:
    """Resolve optional server-mode login password from env or backend/.env."""
    direct = os.getenv("PAPERLENS_SERVER_PASSWORD", "").strip()
    if direct:
        return direct
    resolved_env = (env_file or DEFAULT_ENV_FILE).resolve()
    file_vars = _parse_dotenv_file(resolved_env)
    from_file = file_vars.get("PAPERLENS_SERVER_PASSWORD", "").strip()
    return from_file or None


def build_settings(
    *,
    project_root: Path | None = None,
    data_dir: Path | None = None,
    exchange_dir: Path | None = None,
    db_path: Path | None = None,
    frontend_dist_dir: Path | None = None,
    zotero_dir: Path | None = None,
    env_file: Path | None = None,
    host: str | None = None,
    port: int | None = None,
) -> Settings:
    """Build settings from explicit overrides or environment variables."""
    root = (project_root or PROJECT_ROOT).resolve()
    env_data = os.getenv("PAPERLENS_DATA_DIR")
    resolved_data = (data_dir or (Path(env_data) if env_data else root / "data")).resolve()

    env_exchange = os.getenv("PAPERLENS_EXCHANGE_DIR")
    resolved_exchange = (
        exchange_dir or (Path(env_exchange) if env_exchange else root / "workspace_exchange")
    ).resolve()

    env_db = os.getenv("PAPERLENS_DB_PATH")
    resolved_db = (db_path or (Path(env_db) if env_db else resolved_data / "paper_lens.db")).resolve()

    resolved_frontend = (frontend_dist_dir or (root / "frontend" / "dist")).resolve()
    env_zotero = os.getenv("PAPERLENS_ZOTERO_DIR")
    resolved_zotero = (
        zotero_dir or (Path(env_zotero) if env_zotero else Path.home() / "Zotero")
    ).resolve()
    resolved_env_file = (env_file or (root / "backend" / ".env")).resolve()

    resolved_host = host or os.getenv("PAPERLENS_HOST", "127.0.0.1")
    resolved_port = port if port is not None else int(os.getenv("PAPERLENS_PORT", "8765"))

    settings = Settings(
        project_root=root,
        data_dir=resolved_data,
        db_path=resolved_db,
        pdfs_dir=resolved_data / "pdfs",
        translated_pdfs_dir=resolved_data / "translated_pdfs",
        figures_dir=resolved_data / "figures",
        samples_dir=resolved_data / "samples",
        tmp_dir=resolved_data / "tmp",
        exchange_dir=resolved_exchange,
        to_translate_dir=resolved_exchange / "to_translate",
        translated_dir=resolved_exchange / "translated",
        frontend_dist_dir=resolved_frontend,
        zotero_dir=resolved_zotero,
        env_file=resolved_env_file,
        host=resolved_host,
        port=resolved_port,
    )
    settings.ensure_directories()
    return settings
