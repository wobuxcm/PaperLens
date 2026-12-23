"""Detect local IPv4 LAN addresses for iPad access (no packets are sent)."""

from __future__ import annotations

import ipaddress
import socket


def _is_usable_lan_ip(value: str) -> bool:
    try:
        ip = ipaddress.IPv4Address(value)
    except ipaddress.AddressValueError:
        return False
    if ip.is_loopback or ip.is_link_local or ip.is_unspecified or ip.is_multicast:
        return False
    # 198.18.0.0/15 is used by Clash/mihomo TUN & fake-ip; never reachable from an iPad.
    if ip in ipaddress.IPv4Network("198.18.0.0/15"):
        return False
    return ip.is_private


def _rank(value: str) -> int:
    if value.startswith("192.168."):
        return 0
    if value.startswith("10."):
        return 1
    return 2


def detect_lan_ipv4_addresses() -> list[str]:
    """Return private IPv4 addresses of this machine, most likely Wi-Fi/Ethernet first."""
    candidates: set[str] = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            candidates.add(str(info[4][0]))
    except socket.gaierror:
        pass

    # UDP "connect" only asks the OS routing table which interface would be used; nothing is sent.
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("192.168.255.255", 9))
        candidates.add(str(probe.getsockname()[0]))
    except OSError:
        pass
    finally:
        probe.close()

    usable = [ip for ip in candidates if _is_usable_lan_ip(ip)]
    return sorted(usable, key=lambda ip: (_rank(ip), tuple(int(p) for p in ip.split("."))))
