from __future__ import annotations

from datetime import datetime, timezone
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import time
from typing import Any, Iterator

ALL_CATEGORIES = (
  "cpu",
  "gpu",
  "memory",
  "storage",
  "display",
  "graphics_apis",
  "software",
)

_SUBPROCESS_TIMEOUT_S = 3.0


def normalize_system_info_request(
  categories: Any = None,
  include_software_versions: Any = True,
) -> tuple[list[str], bool]:
  if categories is None:
    normalized_categories = list(ALL_CATEGORIES)
  elif isinstance(categories, list):
    normalized_categories = [
      str(c) for c in categories if isinstance(c, str) and c in ALL_CATEGORIES
    ]
    if not normalized_categories:
      normalized_categories = list(ALL_CATEGORIES)
  else:
    raise ValueError("categories must be an array of valid category names.")

  include_versions = True if include_software_versions is None else bool(include_software_versions)
  return normalized_categories, include_versions


def _run_cmd(args: list[str], timeout: float = _SUBPROCESS_TIMEOUT_S) -> str | None:
  try:
    creationflags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    proc = subprocess.run(
      args,
      capture_output=True,
      text=True,
      encoding="utf-8",
      errors="replace",
      timeout=timeout,
      check=False,
      creationflags=creationflags,
    )
    output = (proc.stdout or "").strip()
    if not output and proc.stderr:
      output = proc.stderr.strip()
    return output or None
  except Exception:
    return None


def _run_powershell(script: str, timeout: float = 5.0) -> str | None:
  if sys.platform != "win32":
    return None
  return _run_cmd(
    ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
    timeout=timeout,
  )


def _collect_cpu() -> dict[str, Any]:
  model: str | None = platform.processor() or None
  arch: str | None = platform.machine() or None
  logical_cores: int | None = os.cpu_count()
  physical_cores: int | None = None
  max_clock_mhz: int | None = None
  current_load_percent: float | None = None

  if sys.platform == "win32":
    try:
      import winreg

      with winreg.OpenKey(
        winreg.HKEY_LOCAL_MACHINE,
        r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
      ) as key:
        name_val, _ = winreg.QueryValueEx(key, "ProcessorNameString")
        if isinstance(name_val, str) and name_val.strip():
          model = name_val.strip()
        mhz_val, _ = winreg.QueryValueEx(key, "~MHz")
        if isinstance(mhz_val, int):
          max_clock_mhz = mhz_val
    except Exception:
      pass

    ps_out = _run_powershell(
      "Get-CimInstance Win32_Processor | Select-Object -First 1 NumberOfCores,MaxClockSpeed,LoadPercentage | ConvertTo-Json -Compress"
    )
    if ps_out:
      try:
        data = json.loads(ps_out)
        if isinstance(data, dict):
          if data.get("NumberOfCores") is not None:
            physical_cores = int(data["NumberOfCores"])
          if data.get("MaxClockSpeed") is not None:
            max_clock_mhz = int(data["MaxClockSpeed"])
          if data.get("LoadPercentage") is not None:
            current_load_percent = float(data["LoadPercentage"])
      except Exception:
        pass
  elif sys.platform == "darwin":
    brand = _run_cmd(["sysctl", "-n", "machdep.cpu.brand_string"])
    if brand:
      model = brand
    phys = _run_cmd(["sysctl", "-n", "hw.physicalcpu"])
    if phys and phys.isdigit():
      physical_cores = int(phys)
  else:
    lscpu = _run_cmd(["lscpu"])
    if lscpu:
      for line in lscpu.splitlines():
        if line.startswith("Model name:"):
          model = line.split(":", 1)[1].strip()
        elif line.startswith("CPU max MHz:"):
          try:
            max_clock_mhz = int(float(line.split(":", 1)[1].strip()))
          except ValueError:
            pass

  return {
    "model": model,
    "architecture": arch,
    "physical_cores": physical_cores,
    "logical_cores": logical_cores,
    "max_clock_mhz": max_clock_mhz,
    "current_load_percent": current_load_percent,
  }


def _collect_gpus() -> list[dict[str, Any]]:
  gpus: list[dict[str, Any]] = []
  cuda_version: str | None = None

  if shutil.which("nvidia-smi"):
    smi_header = _run_cmd(["nvidia-smi"])
    if smi_header:
      match = re.search(r"CUDA Version:\s*([0-9.]+)", smi_header)
      if match:
        cuda_version = match.group(1)

    smi_csv = _run_cmd(
      [
        "nvidia-smi",
        "--query-gpu=name,memory.total,memory.free,driver_version",
        "--format=csv,noheader,nounits",
      ]
    )
    if smi_csv:
      for line in smi_csv.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) >= 4:
          try:
            vram_total = int(float(parts[1]))
          except ValueError:
            vram_total = None
          try:
            vram_free = int(float(parts[2]))
          except ValueError:
            vram_free = None
          gpus.append(
            {
              "name": parts[0],
              "vendor": "NVIDIA",
              "vram_total_mb": vram_total,
              "vram_free_mb": vram_free,
              "driver_version": parts[3] or None,
              "cuda_version": cuda_version,
            }
          )

  if sys.platform == "win32":
    ps_out = _run_powershell(
      "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterCompatibility,AdapterRAM,DriverVersion | ConvertTo-Json -Compress"
    )
    if ps_out:
      try:
        raw = json.loads(ps_out)
        items = raw if isinstance(raw, list) else [raw]
        existing_names = {g["name"].lower() for g in gpus}
        for item in items:
          if not isinstance(item, dict) or not item.get("Name"):
            continue
          name = str(item["Name"]).strip()
          if name.lower() in existing_names:
            continue
          ram_bytes = item.get("AdapterRAM")
          vram_mb = int(ram_bytes / (1024 * 1024)) if isinstance(ram_bytes, (int, float)) and ram_bytes > 0 else None
          gpus.append(
            {
              "name": name,
              "vendor": str(item.get("AdapterCompatibility") or "").strip() or None,
              "vram_total_mb": vram_mb,
              "vram_free_mb": None,
              "driver_version": str(item.get("DriverVersion") or "").strip() or None,
              "cuda_version": None,
            }
          )
      except Exception:
        pass

  return gpus


def _collect_memory() -> dict[str, Any]:
  ram_total_mb: int | None = None
  ram_available_mb: int | None = None
  ram_used_percent: float | None = None
  swap_total_mb: int | None = None
  swap_free_mb: int | None = None

  if sys.platform == "win32":
    try:
      import ctypes

      class MEMORYSTATUSEX(ctypes.Structure):
        _fields_ = [
          ("dwLength", ctypes.c_ulong),
          ("dwMemoryLoad", ctypes.c_ulong),
          ("ullTotalPhys", ctypes.c_ulonglong),
          ("ullAvailPhys", ctypes.c_ulonglong),
          ("ullTotalPageFile", ctypes.c_ulonglong),
          ("ullAvailPageFile", ctypes.c_ulonglong),
          ("ullTotalVirtual", ctypes.c_ulonglong),
          ("ullAvailVirtual", ctypes.c_ulonglong),
          ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
        ]

      stat = MEMORYSTATUSEX()
      stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
      if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
        ram_total_mb = int(stat.ullTotalPhys / (1024 * 1024))
        ram_available_mb = int(stat.ullAvailPhys / (1024 * 1024))
        ram_used_percent = float(stat.dwMemoryLoad)
        swap_total_mb = max(0, int((stat.ullTotalPageFile - stat.ullTotalPhys) / (1024 * 1024)))
        swap_free_mb = max(0, int((stat.ullAvailPageFile - stat.ullAvailPhys) / (1024 * 1024)))
    except Exception:
      pass
  elif os.path.exists("/proc/meminfo"):
    try:
      meminfo: dict[str, int] = {}
      with open("/proc/meminfo", "r", encoding="utf-8") as f:
        for line in f:
          if ":" in line:
            k, v = line.split(":", 1)
            parts = v.strip().split()
            if parts and parts[0].isdigit():
              meminfo[k] = int(parts[0])
      if "MemTotal" in meminfo:
        ram_total_mb = meminfo["MemTotal"] // 1024
      if "MemAvailable" in meminfo:
        ram_available_mb = meminfo["MemAvailable"] // 1024
      if ram_total_mb and ram_available_mb is not None:
        ram_used_percent = round(((ram_total_mb - ram_available_mb) / ram_total_mb) * 100.0, 1)
      if "SwapTotal" in meminfo:
        swap_total_mb = meminfo["SwapTotal"] // 1024
      if "SwapFree" in meminfo:
        swap_free_mb = meminfo["SwapFree"] // 1024
    except Exception:
      pass

  return {
    "ram_total_mb": ram_total_mb,
    "ram_available_mb": ram_available_mb,
    "ram_used_percent": ram_used_percent,
    "swap_total_mb": swap_total_mb,
    "swap_free_mb": swap_free_mb,
  }


def _collect_storage() -> list[dict[str, Any]]:
  storage: list[dict[str, Any]] = []
  if sys.platform == "win32":
    ps_out = _run_powershell(
      "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,FileSystem,Size,FreeSpace | ConvertTo-Json -Compress"
    )
    if ps_out:
      try:
        raw = json.loads(ps_out)
        items = raw if isinstance(raw, list) else [raw]
        for item in items:
          if not isinstance(item, dict) or not item.get("DeviceID"):
            continue
          size = item.get("Size")
          free = item.get("FreeSpace")
          storage.append(
            {
              "mount": str(item["DeviceID"]),
              "filesystem": str(item.get("FileSystem") or "").strip() or None,
              "total_gb": round(size / (1024**3), 2) if isinstance(size, (int, float)) else None,
              "free_gb": round(free / (1024**3), 2) if isinstance(free, (int, float)) else None,
            }
          )
        return storage
      except Exception:
        pass

    for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
      drive = f"{letter}:\\"
      if os.path.exists(drive):
        try:
          usage = shutil.disk_usage(drive)
          storage.append(
            {
              "mount": f"{letter}:",
              "filesystem": None,
              "total_gb": round(usage.total / (1024**3), 2),
              "free_gb": round(usage.free / (1024**3), 2),
            }
          )
        except Exception:
          pass
  else:
    try:
      usage = shutil.disk_usage("/")
      storage.append(
        {
          "mount": "/",
          "filesystem": None,
          "total_gb": round(usage.total / (1024**3), 2),
          "free_gb": round(usage.free / (1024**3), 2),
        }
      )
    except Exception:
      pass
  return storage


def _collect_displays() -> list[dict[str, Any]]:
  displays: list[dict[str, Any]] = []
  if sys.platform == "win32":
    ps_out = _run_powershell(
      "Get-CimInstance Win32_VideoController | Where-Object { $_.CurrentHorizontalResolution -ne $null } | Select-Object Name,CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate | ConvertTo-Json -Compress"
    )
    if ps_out:
      try:
        raw = json.loads(ps_out)
        items = raw if isinstance(raw, list) else [raw]
        for item in items:
          if not isinstance(item, dict):
            continue
          w = item.get("CurrentHorizontalResolution")
          h = item.get("CurrentVerticalResolution")
          hz = item.get("CurrentRefreshRate")
          displays.append(
            {
              "name": str(item.get("Name") or "").strip() or None,
              "resolution": f"{w}x{h}" if w and h else None,
              "refresh_rate_hz": int(hz) if isinstance(hz, (int, float)) and hz > 0 else None,
              "hdr_supported": None,
            }
          )
      except Exception:
        pass
  return displays


def _collect_graphics_apis() -> dict[str, Any]:
  directx_version: str | None = None
  directx_feature_level: str | None = None
  vulkan_version: str | None = None
  opengl_version: str | None = None
  metal_support: str | None = None

  if sys.platform == "win32":
    try:
      import winreg

      with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\DirectX") as key:
        ver, _ = winreg.QueryValueEx(key, "Version")
        if isinstance(ver, str):
          directx_version = "DirectX 12" if ver.startswith("4.09") or ver.startswith("10.") else ver
    except Exception:
      directx_version = "DirectX 12" if platform.release() in {"10", "11"} else None
  elif sys.platform == "darwin":
    metal_support = "Supported"

  if shutil.which("vulkaninfo"):
    vk_out = _run_cmd(["vulkaninfo", "--summary"])
    if vk_out:
      match = re.search(r"Vulkan Instance Version:\s*([0-9.]+)", vk_out)
      if match:
        vulkan_version = match.group(1)

  return {
    "directx_version": directx_version,
    "directx_feature_level": directx_feature_level,
    "vulkan_version": vulkan_version,
    "opengl_version": opengl_version,
    "metal_support": metal_support,
  }


def _get_uptime_seconds() -> int | None:
  if sys.platform == "win32":
    try:
      import ctypes

      get_tick = ctypes.windll.kernel32.GetTickCount64
      get_tick.restype = ctypes.c_ulonglong
      ms = get_tick()
      return int(ms // 1000)
    except Exception:
      return None
  elif os.path.exists("/proc/uptime"):
    try:
      with open("/proc/uptime", "r", encoding="utf-8") as f:
        return int(float(f.read().split()[0]))
    except Exception:
      return None
  return None


def _probe_version(cmd: str, args: list[str] | None = None) -> str | None:
  if not shutil.which(cmd):
    return None
  out = _run_cmd([cmd, *(args or ["--version"])], timeout=2.0)
  if not out:
    return "installed"
  first_line = out.splitlines()[0].strip()
  return first_line[:120] if first_line else "installed"


def _collect_software(include_versions: bool) -> dict[str, Any]:
  runtimes: dict[str, str | None] = {}
  gpu_sdks: dict[str, str | None] = {}

  if include_versions:
    runtime_probes = {
      "python": ("python", ["--version"]),
      "node": ("node", ["--version"]),
      "npm": ("npm", ["--version"]),
      "git": ("git", ["--version"]),
      "ollama": ("ollama", ["--version"]),
      "ffmpeg": ("ffmpeg", ["-version"]),
      "docker": ("docker", ["--version"]),
      "rustc": ("rustc", ["--version"]),
      "dotnet": ("dotnet", ["--version"]),
    }
    for name, (cmd, args) in runtime_probes.items():
      runtimes[name] = _probe_version(cmd, args)

    gpu_sdks["cuda"] = _probe_version("nvcc", ["--version"])
    gpu_sdks["rocm"] = _probe_version("rocminfo", ["--version"])
    gpu_sdks["vulkan_sdk"] = "installed" if os.environ.get("VULKAN_SDK") or shutil.which("vulkaninfo") else None

  return {
    "os_name": platform.system(),
    "os_version": platform.version(),
    "os_build": platform.release(),
    "hostname": socket.gethostname() or None,
    "uptime_seconds": _get_uptime_seconds(),
    "runtimes": runtimes,
    "gpu_sdks": gpu_sdks,
    "installed_packages_count": None,
  }


def collect_system_info(
  categories: list[str] | None = None,
  include_software_versions: bool = True,
) -> dict[str, Any]:
  selected = categories or list(ALL_CATEGORIES)
  return {
    "collected_at": datetime.now(timezone.utc).isoformat(),
    "cpu": _collect_cpu() if "cpu" in selected else {
      "model": None,
      "architecture": None,
      "physical_cores": None,
      "logical_cores": None,
      "max_clock_mhz": None,
      "current_load_percent": None,
    },
    "gpus": _collect_gpus() if "gpu" in selected else [],
    "memory": _collect_memory() if "memory" in selected else {
      "ram_total_mb": None,
      "ram_available_mb": None,
      "ram_used_percent": None,
      "swap_total_mb": None,
      "swap_free_mb": None,
    },
    "storage": _collect_storage() if "storage" in selected else [],
    "displays": _collect_displays() if "display" in selected else [],
    "graphics_apis": _collect_graphics_apis() if "graphics_apis" in selected else {
      "directx_version": None,
      "directx_feature_level": None,
      "vulkan_version": None,
      "opengl_version": None,
      "metal_support": None,
    },
    "software": _collect_software(include_software_versions) if "software" in selected else {
      "os_name": platform.system(),
      "os_version": platform.version(),
      "os_build": platform.release(),
      "hostname": None,
      "uptime_seconds": None,
      "runtimes": {},
      "gpu_sdks": {},
      "installed_packages_count": None,
    },
  }


def stream_system_info(
  categories: list[str],
  include_software_versions: bool = True,
) -> Iterator[dict[str, Any]]:
  started_at = time.perf_counter()
  yield {"type": "started"}
  yield {"type": "output", "text": f"Collecting system info ({', '.join(categories)})...\n"}

  try:
    info = collect_system_info(categories, include_software_versions)
    duration_ms = int((time.perf_counter() - started_at) * 1000)
    summary_lines = [f"Collected system info ({', '.join(categories)}) in {duration_ms}ms."]
    yield {
      "type": "complete",
      "result": {
        "categories": categories,
        "info": info,
        "summary_text": "\n".join(summary_lines),
        "success": True,
        "error": None,
        "duration_ms": duration_ms,
      },
    }
  except Exception as error:
    duration_ms = int((time.perf_counter() - started_at) * 1000)
    yield {
      "type": "complete",
      "result": {
        "categories": categories,
        "info": None,
        "summary_text": "",
        "success": False,
        "error": str(error),
        "duration_ms": duration_ms,
      },
    }
