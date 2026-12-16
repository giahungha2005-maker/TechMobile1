"""Hạ tầng dùng chung cho kiểm thử E2E (pytest + Selenium) của TechMobile.

Yêu cầu trước khi chạy pytest (hai terminal):
    npm run server:test   # API trên bản sao db (.test-data/db.test.json), bật hộp thư OTP demo
    npm run dev           # giao diện Vite (mặc định http://localhost:5173)

Biến môi trường tùy chọn:
    TM_BASE_URL   địa chỉ giao diện (mặc định http://localhost:5173)
    TM_API_URL    địa chỉ API (mặc định http://127.0.0.1:3000)
    TM_HEADLESS=1 chạy Chrome không giao diện
"""

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

import pytest
from selenium import webdriver

BASE_URL = os.environ.get("TM_BASE_URL", "http://localhost:5173").rstrip("/")
API_URL = os.environ.get("TM_API_URL", "http://127.0.0.1:3000").rstrip("/")
HEADLESS = os.environ.get("TM_HEADLESS", "0") == "1"

# Tài khoản ngân hàng GIẢ LẬP trong server/sandbox-bank.seed.json (reset mỗi lần khởi động server).
BANK_ACCOUNT = ("demo_bank", "bank123")
BANK_POOR_ACCOUNT = ("demo_poor", "bank123")
BANK_LOCKED_ACCOUNT = ("demo_locked", "bank123")


def api(method, path, body=None, headers=None):
    """Gọi API bằng thư viện chuẩn, trả về (status, dữ liệu JSON)."""
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(
        API_URL + path,
        data=data,
        method=method,
        headers={"Content-Type": "application/json", **(headers or {})},
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, json.loads(response.read().decode("utf-8") or "null")
    except urllib.error.HTTPError as error:
        payload = error.read().decode("utf-8")
        try:
            return error.code, json.loads(payload)
        except ValueError:
            return error.code, {"message": payload}


class Mailbox:
    """Đọc hộp thư OTP demo của server kiểm thử (GET /__dev/outbox)."""

    def messages(self, **query):
        query = {key: value for key, value in query.items() if value}
        status, data = api("GET", "/__dev/outbox?" + urllib.parse.urlencode(query))
        assert status == 200, f"Không đọc được hộp thư OTP demo: {status} {data}"
        return data

    def count(self, **query):
        return len(self.messages(**query))

    def code_for(self, challenge_id, exclude=(), timeout=10):
        """Chờ và trả về mã mới nhất của một phiên OTP (bỏ qua các mã trong exclude)."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            codes = [m["code"] for m in self.messages(challengeId=challenge_id)]
            if codes and codes[-1] not in exclude:
                return codes[-1]
            time.sleep(0.2)
        raise AssertionError(f"Không nhận được mã OTP cho phiên {challenge_id}")


def _reachable(url):
    try:
        urllib.request.urlopen(url, timeout=5)
        return True
    except urllib.error.HTTPError:
        return True
    except (urllib.error.URLError, OSError):
        return False


@pytest.fixture(scope="session", autouse=True)
def require_test_servers():
    """Dừng sớm với hướng dẫn rõ ràng nếu chưa chạy server kiểm thử hoặc giao diện."""
    status, _ = api("GET", "/__dev/outbox")
    if status != 200:
        pytest.exit(
            f"Không thấy API kiểm thử tại {API_URL}. Hãy chạy `npm run server:test` "
            "(không dùng `npm run server`: chế độ thường không mở hộp thư OTP).",
            returncode=2,
        )
    if not _reachable(BASE_URL):
        pytest.exit(f"Không thấy giao diện tại {BASE_URL}. Hãy chạy `npm run dev`.", returncode=2)


@pytest.fixture(scope="session")
def mailbox():
    return Mailbox()


@pytest.fixture
def driver():
    # Chrome với cửa sổ cố định, tắt trình quản lý/cảnh báo mật khẩu để không che giao diện.
    options = webdriver.ChromeOptions()
    options.add_argument("--window-size=1440,1000")
    if HEADLESS:
        options.add_argument("--headless=new")
    options.add_experimental_option(
        "prefs",
        {
            "credentials_enable_service": False,
            "profile.password_manager_enabled": False,
            "profile.password_manager_leak_detection": False,
        },
    )
    browser = webdriver.Chrome(options=options)
    yield browser
    browser.quit()


def new_customer(prefix="e2e"):
    """Khách hàng mới, duy nhất cho mỗi lần chạy (chạy lại không bị trùng email)."""
    suffix = uuid.uuid4().hex[:8]
    return {
        "fullName": f"Khách {prefix} {suffix}",
        "username": f"{prefix}_{suffix}",
        "email": f"{prefix}_{suffix}@example.test",
        "phone": "0987654321",
        "address": "Hà Nội",
        "password": "Khach@123",
    }


@pytest.fixture
def customer():
    return new_customer()


@pytest.fixture
def registered_customer(mailbox):
    """Tạo nhanh khách đã xác thực email qua API (dùng cho các test không kiểm luồng đăng ký)."""
    user = new_customer("buyer")
    status, started = api("POST", "/auth/register/start", user)
    assert status in (200, 201), started
    if started.get("otpRequired"):
        code = mailbox.code_for(started["challengeId"])
        status, created = api("POST", "/auth/register/verify", {"challengeId": started["challengeId"], "otp": code})
        assert status == 201, created
    return user
