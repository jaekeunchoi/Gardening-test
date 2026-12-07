import os
import socket
import uvicorn


def get_lan_ip() -> str:
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.3)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        return ip
    except OSError:
        return "127.0.0.1"


def is_port_in_use(port: int) -> bool:
    for host in ("127.0.0.1", "0.0.0.0"):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(0.2)
            if s.connect_ex((host if host != "0.0.0.0" else "127.0.0.1", port)) == 0:
                return True
    return False


def pick_port(preferred: int) -> int:
    port = preferred
    while is_port_in_use(port) and port < preferred + 50:
        port += 1
    return port


if __name__ == "__main__":
    preferred_port = int(os.environ.get("PORT", "8010"))
    port = pick_port(preferred_port)
    lan_ip = get_lan_ip()
    print("=" * 60)
    print("ThinkWise 스타일 텃밭관리 마인드맵 서버 시작")
    print(f"  - 로컬 접속: http://localhost:{port}")
    print(f"  - 협업 LAN 접속: http://{lan_ip}:{port}")
    print("=" * 60)
    uvicorn.run("app.main:app", host="0.0.0.0", port=port, reload=False)
