from __future__ import annotations

from typing import Any, Dict, List, Optional

from backend.image_gen.catalog import catalog_with_disk_status


class LocalSdcppProvider:
    id = "local_sdcpp"
    name = "Local (stable-diffusion.cpp)"
    is_local = True
    supports_ref_edit = True
    secret_key: Optional[str] = None
    default_model = ""

    def list_models(self, refresh: bool = False) -> List[Dict[str, Any]]:
        _ = refresh
        return catalog_with_disk_status(create_dirs=False)

    def test_connection(self, api_key_override: Optional[str] = None) -> Dict[str, Any]:
        _ = api_key_override
        from backend.image_gen import installer

        status = installer.get_status()
        installed = bool(status.get("installed"))
        return {
            "ok": installed,
            "message": "stable-diffusion.cpp is installed." if installed else "stable-diffusion.cpp is not installed.",
        }
