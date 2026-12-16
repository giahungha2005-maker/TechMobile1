"""Kiểm thử E2E hành trình khách hàng TechMobile (pytest + Selenium).

Bao gồm hai tiêu chí bảo mật mới:
  1. Đăng ký / đăng nhập xác thực bằng mã OTP gửi qua email.
  2. Thanh toán qua ngân hàng GIẢ LẬP "TechBank Sandbox": đăng nhập ngân hàng → nhận OTP → xác nhận.

Chạy:  npm run server:test  +  npm run dev  rồi  pytest -v test_customer_order_journey.py
Mã OTP được đọc từ hộp thư demo của server kiểm thử (xem conftest.py), không đoán hay cố định.
"""

import re
from urllib.parse import parse_qs, urlparse

from selenium.common.exceptions import (
    NoAlertPresentException,
    NoSuchElementException,
    StaleElementReferenceException,
)
from selenium.webdriver import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import Select, WebDriverWait

from conftest import (
    BANK_ACCOUNT,
    BANK_LOCKED_ACCOUNT,
    BANK_POOR_ACCOUNT,
    BASE_URL,
    api,
)

# Tài khoản nhân viên có sẵn trong db.json (server kiểm thử dùng bản sao).
STAFF_USERNAME = "staff"
STAFF_PASSWORD = "123123"
SECOND_SAMSUNG_NAME = "Samsung Galaxy Z Flip7 5G"
WAIT_SECONDS = 12
HISTORY_CARD = "main .card.shadow-sm.mb-4"  # Thẻ đơn hàng trong trang lịch sử đơn
OTP_STEP = '[data-testid="otp-step"]'
# Nút gửi của form đăng nhập (header cũng có form tìm kiếm với nút submit, phải tránh bấm nhầm).
LOGIN_SUBMIT = "//form[.//input[@name='account']]//button[@type='submit']"
# Các vùng báo lỗi hiển thị trong trang, dùng để in nguyên nhân khi test thất bại.
ERROR_AREAS = ("register-error", "login-error", "otp-error", "bank-error")


# ---------------------------------------------------------------------------
# Tiện ích chờ / thao tác chung
# ---------------------------------------------------------------------------

def wait_for(driver, condition, timeout=WAIT_SECONDS, message=""):
    # Chờ điều kiện thỏa mãn, bỏ qua lỗi phần tử cũ do React render lại
    return WebDriverWait(
        driver, timeout, ignored_exceptions=(StaleElementReferenceException,)
    ).until(condition, message)


def wait_for_path(driver, path, query=None):
    # Chờ URL hiện tại khớp đường dẫn (và query nếu có)
    def matches_url(current_driver):
        parsed = urlparse(current_driver.current_url)
        if parsed.path != path:
            return False
        return query is None or parse_qs(parsed.query) == query

    return wait_for(driver, matches_url, message=f"Expected path: {path}")


def wait_for_path_matching(driver, pattern):
    # Chờ URL khớp biểu thức chính quy, trả về path
    def matches(current_driver):
        path = urlparse(current_driver.current_url).path
        return path if re.fullmatch(pattern, path) else False

    return wait_for(driver, matches, message=f"Expected path pattern: {pattern}")


def find(driver, selector, root=None):
    # Tìm phần tử theo CSS selector sau khi chờ xuất hiện
    return wait_for(
        driver,
        lambda _: (root or driver).find_element(By.CSS_SELECTOR, selector),
        message=f"Element not found: {selector}",
    )


def tid(name):
    return f'[data-testid="{name}"]'


def click(driver, selector):
    # Chờ phần tử có thể bấm rồi bấm bằng chuột
    def click_when_ready(current_driver):
        button = EC.element_to_be_clickable((By.CSS_SELECTOR, selector))(current_driver)
        if not button:
            return False
        ActionChains(current_driver).move_to_element(button).click().perform()
        return True

    wait_for(driver, click_when_ready, message=f"Cannot click: {selector}")


def click_element(driver, element):
    ActionChains(driver).move_to_element(element).click().perform()


def click_text(driver, tag, label, root=None):
    # Bấm phần tử theo thẻ và nội dung chữ (đang bật)
    def try_click(_):
        for element in (root or driver).find_elements(By.TAG_NAME, tag):
            if element.text.strip() == label and element.is_enabled():
                click_element(driver, element)
                return True
        return False

    wait_for(driver, try_click, message=f"Cannot click <{tag}>: {label}")


def click_button(driver, label, root=None):
    click_text(driver, "button", label, root)


def click_link(driver, label, root=None):
    click_text(driver, "a", label, root)


def button_with_text(root, label):
    for button in root.find_elements(By.TAG_NAME, "button"):
        if button.text.strip() == label:
            return button
    raise NoSuchElementException(f"Button not found: {label}")


def has_button(root, label):
    return any(b.text.strip() == label for b in root.find_elements(By.TAG_NAME, "button"))


def accept_alert(driver, expected_text):
    # Chờ hộp thoại alert/confirm, kiểm tra nội dung rồi bấm OK
    alert = wait_for(driver, EC.alert_is_present())
    assert expected_text in alert.text, alert.text
    alert.accept()


def fill(driver, selector, value):
    field = find(driver, selector)
    field.clear()
    field.send_keys(value)


def wait_for_text(driver, selector, text, timeout=WAIT_SECONDS):
    # Chờ phần tử chứa đoạn chữ (dùng cho thông báo lỗi hiển thị trong trang)
    return wait_for(
        driver,
        lambda current_driver: text.lower()
        in current_driver.find_element(By.CSS_SELECTOR, selector).text.lower()
        and current_driver.find_element(By.CSS_SELECTOR, selector),
        timeout=timeout,
        message=f"'{text}' not found in {selector}",
    )


def wait_for_toast(driver, text):
    def toast_is_visible(current_driver):
        return any(
            text.lower() in toast.text.lower()
            for toast in current_driver.find_elements(By.CSS_SELECTOR, "#toastContainer .toast")
        )

    wait_for(driver, toast_is_visible, timeout=5, message=f"Toast not found: {text}")


def card_with_text(driver, selector, text):
    for card in driver.find_elements(By.CSS_SELECTOR, selector):
        if text in card.text:
            return card
    raise NoSuchElementException(f"Card not found: {text}")


def order_id_from_history_card(card):
    match = re.search(r"Đơn hàng #(\d{13})(?!\d)", card.text)
    assert match, f"Could not find order number in: {card.text}"
    return match.group(1)


def catalog_card_for(driver, product_name):
    for card in driver.find_elements(By.CSS_SELECTOR, ".product-card"):
        if card.find_element(By.CSS_SELECTOR, ".product-name").text.strip() == product_name:
            return card
    raise NoSuchElementException(f"Product not found: {product_name}")


def click_in_card(driver, product_name, selector):
    def try_click(current_driver):
        card = catalog_card_for(current_driver, product_name)
        click_element(current_driver, card.find_element(By.CSS_SELECTOR, selector))
        return True

    wait_for(driver, try_click, message=f"Cannot click {selector}: {product_name}")


def local_storage(driver, key):
    return driver.execute_script("return window.localStorage.getItem(arguments[0])", key)


# ---------------------------------------------------------------------------
# Xác thực OTP: đăng ký / đăng nhập / đăng xuất
# ---------------------------------------------------------------------------

def page_errors(driver):
    # Gom các thông báo lỗi đang hiển thị để thông báo thất bại dễ hiểu hơn
    texts = []
    for name in ERROR_AREAS:
        texts += [f"{name}: {e.text}" for e in driver.find_elements(By.CSS_SELECTOR, tid(name)) if e.text.strip()]
    return "; ".join(texts)


def wait_for_otp_step(driver, timeout=WAIT_SECONDS):
    # Chờ bước OTP; nếu trang báo lỗi thì dừng ngay và in lỗi đó (thay vì chờ hết giờ)
    def step_or_error(current_driver):
        steps = current_driver.find_elements(By.CSS_SELECTOR, OTP_STEP)
        if steps:
            return steps[0]
        errors = [e for name in ("register-error", "login-error") for e in current_driver.find_elements(By.CSS_SELECTOR, tid(name)) if e.text.strip()]
        return ("error", errors[0].text) if errors else False

    try:
        result = wait_for(driver, step_or_error, timeout=timeout, message="OTP step did not appear")
    except Exception as error:
        raise AssertionError(f"Không thấy bước OTP tại {driver.current_url}. Lỗi trên trang: {page_errors(driver) or 'không có'}") from error
    if isinstance(result, tuple):
        raise AssertionError(f"Trang báo lỗi thay vì chuyển sang bước OTP: {result[1]} (URL {driver.current_url})")
    return result


def otp_challenge_id(driver):
    # Mã phiên OTP hiện tại (gắn trên form để test lấy đúng mã trong hộp thư demo)
    step = wait_for_otp_step(driver)
    return wait_for(driver, lambda _: step.get_attribute("data-challenge-id"), message="OTP step has no challenge id")


def submit_otp(driver, code):
    fill(driver, tid("otp-input"), code)
    click(driver, tid("otp-submit") + ":enabled")


def submit_otp_expect_error(driver, code, text):
    # Gửi mã và chờ thông báo lỗi MỚI (lỗi cũ bị gỡ khi gửi lại) có chứa text
    old_errors = driver.find_elements(By.CSS_SELECTOR, tid("otp-error"))
    submit_otp(driver, code)
    if old_errors:
        wait_for(driver, EC.staleness_of(old_errors[0]), message="Previous OTP error was not cleared")
    return wait_for_text(driver, tid("otp-error"), text)


def complete_otp(driver, mailbox, exclude=()):
    # Đọc mã mới nhất của phiên đang hiển thị và gửi xác nhận; trả về mã đã dùng
    code = mailbox.code_for(otp_challenge_id(driver), exclude=exclude)
    submit_otp(driver, code)
    return code


def submit_login_form(driver, account, password):
    wait_for_path(driver, "/login")
    fill(driver, 'input[name="account"]', account)
    fill(driver, 'input[name="password"]', password)
    click_login_submit(driver)


def click_login_submit(driver):
    button = wait_for(driver, EC.element_to_be_clickable((By.XPATH, LOGIN_SUBMIT)), message="Login submit button not clickable")
    click_element(driver, button)


def login(driver, mailbox, account, password, home_path):
    # Đăng nhập; nếu server bật OTP thì nhập mã từ hộp thư demo rồi xác nhận alert thành công
    submit_login_form(driver, account, password)

    def otp_or_alert(current_driver):
        try:
            current_driver.switch_to.alert
            return "alert"
        except NoAlertPresentException:
            return "otp" if current_driver.find_elements(By.CSS_SELECTOR, OTP_STEP) else False

    try:
        outcome = wait_for(driver, otp_or_alert, message="Neither OTP step nor login alert appeared")
    except Exception as error:
        raise AssertionError(f"Đăng nhập {account}: không thấy bước OTP hay alert. URL {driver.current_url}. Lỗi trên trang: {page_errors(driver) or 'không có'}") from error
    if outcome == "otp":
        assert "@" in find(driver, tid("otp-masked-to")).text
        complete_otp(driver, mailbox)
    accept_alert(driver, "Đăng nhập thành công")
    wait_for_path(driver, home_path)
    assert local_storage(driver, "authToken"), "Login did not store a session token"


def logout(driver):
    click_button(driver, "Đăng xuất")
    accept_alert(driver, "Bạn có chắc muốn đăng xuất không?")
    wait_for_path(driver, "/login")


def fill_register_form(driver, user):
    driver.get(f"{BASE_URL}/register")
    wait_for_path(driver, "/register")
    fill(driver, 'input[name="fullName"]', user["fullName"])
    fill(driver, 'input[name="username"]', user["username"])
    fill(driver, 'input[name="email"]', user["email"])
    fill(driver, 'input[name="phone"]', user["phone"])
    fill(driver, 'textarea[name="address"]', user["address"])
    fill(driver, 'input[name="password"]', user["password"])
    fill(driver, 'input[name="confirmPassword"]', user["password"])
    click_button(driver, "Đăng ký")


def register_with_otp(driver, mailbox, user):
    # Đăng ký: điền form → nhận OTP qua email → nhập sai một lần (kiểm tra thông báo) → nhập đúng
    fill_register_form(driver, user)
    wait_for_otp_step(driver)
    masked = find(driver, tid("otp-masked-to")).text
    assert masked.endswith("@example.test") and user["email"] not in masked, "Email phải được che bớt"

    status, _ = api("POST", "/auth/login", {"account": user["username"], "password": user["password"]})
    assert status == 401, "Chưa xác thực OTP thì tài khoản chưa được tạo"

    submit_otp_expect_error(driver, "000000", "Còn 4 lần thử")
    complete_otp(driver, mailbox)
    accept_alert(driver, "Đăng ký thành công")
    wait_for_path(driver, "/login")


# ---------------------------------------------------------------------------
# Mua hàng
# ---------------------------------------------------------------------------

def version_buttons(driver):
    option_groups = driver.find_elements(By.CSS_SELECTOR, ".detail-info-box .detail-options")
    return option_groups[0].find_elements(By.CSS_SELECTOR, "button.option-btn")


def version_button(driver, capacity):
    for button in version_buttons(driver):
        if capacity in button.text:
            return button
    raise NoSuchElementException(f"Version not found: {capacity}")


def choose_version(driver, capacity):
    click_element(driver, version_button(driver, capacity))
    wait_for(
        driver,
        lambda current_driver: version_button(current_driver, capacity).get_attribute("aria-pressed") == "true",
        message=f"Version not selected: {capacity}",
    )


def color_buttons(driver):
    return driver.find_elements(By.CSS_SELECTOR, ".detail-options button.option-btn[aria-label]")


def select_available_variant(driver):
    # Duyệt phiên bản × màu để chọn tổ hợp còn hàng
    for index in range(len(version_buttons(driver))):
        click_element(driver, version_buttons(driver)[index])
        for color in color_buttons(driver):
            click_element(driver, color)
            if find(driver, ".detail-buy-btn").is_enabled():
                return True
    return False


def wait_for_product_page(driver, product_name):
    wait_for(
        driver,
        lambda current_driver: re.fullmatch(r"/products/[^/]+", urlparse(current_driver.current_url).path)
        and current_driver.find_element(By.CSS_SELECTOR, ".detail-info-box h1").text == product_name,
        message=f"Expected product page: {product_name}",
    )


def buy_now(driver):
    click(driver, ".detail-buy-btn:enabled")
    wait_for_toast(driver, "vào giỏ")


def open_cart(driver):
    click_button(driver, "Xem giỏ hàng", find(driver, "#cartMiniPanel"))
    wait_for_path(driver, "/cart")


def go_to_checkout(driver):
    wait_for(driver, EC.element_to_be_clickable((By.CSS_SELECTOR, 'a[href="/checkout"]'))).click()
    wait_for_path(driver, "/checkout")


def cart_item_quantity(driver, product_name):
    card = card_with_text(driver, "main .card", product_name)
    return card.find_element(By.XPATH, ".//button[normalize-space(.)='+']/preceding-sibling::span").text


def add_samsung_to_cart(driver):
    # Tìm "samsung", chọn sản phẩm thứ 2 (Galaxy Z Flip7 5G), chọn phiên bản còn hàng và thêm vào giỏ
    driver.get(BASE_URL)
    wait_for_path(driver, "/")
    fill(driver, ".navbar-search-input", "samsung")
    click_button(driver, "Tìm")
    wait_for_path(driver, "/products", {"search": ["samsung"]})

    def click_second_samsung(current_driver):
        cards = current_driver.find_elements(By.CSS_SELECTOR, ".product-card")
        if len(cards) < 2:
            return False
        card = cards[1]
        name = card.find_element(By.CSS_SELECTOR, ".product-name").text.strip()
        buy_button = card.find_element(By.CSS_SELECTOR, "button.buy-btn")
        if name != SECOND_SAMSUNG_NAME or not buy_button.is_enabled():
            return False
        ActionChains(current_driver).move_to_element(buy_button).click().perform()
        return name

    product_name = wait_for(driver, click_second_samsung, message="Second Samsung product was not buyable")
    wait_for_product_page(driver, product_name)
    if not find(driver, ".detail-buy-btn").is_enabled():
        assert select_available_variant(driver), "No purchasable product variant was found"
    buy_now(driver)
    return product_name


def checkout_as_guest(driver):
    # Khách chưa đăng nhập bấm đặt hàng → bị chuyển về /login
    click(driver, ".navbar-brand-box")
    wait_for_path(driver, "/")
    open_cart(driver)
    go_to_checkout(driver)
    click_button(driver, "Xác nhận đặt hàng")
    wait_for_path(driver, "/login")


def checkout(driver, note, payment_method):
    # Điền ghi chú, chọn phương thức và đặt hàng (giỏ đang có hàng)
    open_cart(driver)
    go_to_checkout(driver)
    fill(driver, 'textarea[name="note"]', note)
    Select(find(driver, 'select[name="paymentMethod"]')).select_by_value(payment_method)
    if payment_method == "BANK_DEMO":
        assert "không dùng tài khoản ngân hàng thật" in find(driver, tid("bank-demo-note")).text
    click_button(driver, "Xác nhận đặt hàng")


def open_orders(driver):
    driver.get(f"{BASE_URL}/orders")
    wait_for_path(driver, "/orders")


def history_card(driver, text):
    return wait_for(driver, lambda current_driver: card_with_text(current_driver, HISTORY_CARD, text))


# ---------------------------------------------------------------------------
# Ngân hàng giả lập TechBank Sandbox
# ---------------------------------------------------------------------------

def wait_for_bank_page(driver):
    path = wait_for_path_matching(driver, r"/pay/[0-9a-f]{32}")
    banner = find(driver, tid("sandbox-banner")).text
    assert "GIẢ LẬP" in banner and "ngân hàng thật" in banner
    find(driver, tid("payment-summary"))
    return path


def bank_login(driver, account):
    username, password = account
    fill(driver, tid("bank-username"), username)
    fill(driver, tid("bank-password"), password)
    click(driver, tid("bank-login") + ":enabled")


def bank_login_ok(driver, account=BANK_ACCOUNT):
    bank_login(driver, account)
    find(driver, tid("bank-confirm-step"))


def bank_confirm(driver):
    click(driver, tid("bank-confirm") + ":enabled")


def wait_for_payment_result(driver, status):
    result = find(driver, tid("pay-result"))
    wait_for(
        driver,
        lambda current_driver: current_driver.find_element(By.CSS_SELECTOR, tid("pay-result")).get_attribute("data-status") == status,
        message=f"Payment result is not {status}",
    )
    return result


def pay_with_sandbox_bank(driver, mailbox, account=BANK_ACCOUNT):
    # Đăng nhập ngân hàng demo → xác nhận → OTP gửi về số điện thoại → thanh toán thành công
    wait_for_bank_page(driver)
    bank_login_ok(driver, account)
    balance_before = find(driver, tid("bank-balance")).text
    bank_confirm(driver)
    wait_for_otp_step(driver)
    assert "****" in find(driver, tid("otp-masked-to")).text, "Số điện thoại phải được che bớt"
    complete_otp(driver, mailbox)
    wait_for_payment_result(driver, "succeeded")
    reference = find(driver, tid("transaction-ref")).text.strip()
    assert re.fullmatch(r"TBS\d{14}", reference), reference
    assert balance_before, "Balance was not shown before payment"
    return reference


def back_to_orders_from_bank(driver):
    click(driver, tid("pay-back-orders"))
    wait_for_path(driver, "/orders")


# ---------------------------------------------------------------------------
# Các bước nghiệp vụ của hành trình chính
# ---------------------------------------------------------------------------

def place_bank_demo_order_and_pay(driver, mailbox, product_name):
    # Đơn đầu tiên: thanh toán qua ngân hàng demo, kiểm tra hóa đơn và giả lập in
    checkout(driver, "case #1", "BANK_DEMO")
    reference = pay_with_sandbox_bank(driver, mailbox)
    back_to_orders_from_bank(driver)

    order = history_card(driver, "case #1")
    assert product_name in order.text
    for text in ("Ngân hàng demo", "Đã thanh toán", reference):
        assert text in order.text, f"{text} not in order card"
    assert not has_button(order, "Hủy đơn hàng"), "Đơn đã thanh toán không cho khách tự hủy"
    order_id = order_id_from_history_card(order)

    click_button(driver, "Xem hóa đơn", order)
    wait_for(
        driver,
        lambda current_driver: f"#{order_id}" in current_driver.find_element(By.CSS_SELECTOR, ".invoice-print-area").text,
        message=f"Invoice does not show #{order_id}",
    )
    assert reference in find(driver, ".invoice-print-area").text
    # Selenium không bấm được hộp thoại In của trình duyệt nên thay window.print.
    driver.execute_script("window.__seleniumPrintCalled = false; window.print = () => { window.__seleniumPrintCalled = true; };")
    click_button(driver, "In hóa đơn")
    wait_for(driver, lambda current_driver: current_driver.execute_script("return window.__seleniumPrintCalled"), message="window.print was not called")
    click_button(driver, "Đóng")
    wait_for(driver, EC.invisibility_of_element_located((By.CSS_SELECTOR, ".invoice-modal-overlay")))
    return order_id


def admin_order_card(driver, order_id):
    selector = f'[data-order-id="{order_id}"]'
    card = find(driver, selector)
    assert f"#{order_id}" in card.text
    return selector


def open_admin_orders(driver):
    click(driver, 'a[href="/admin/orders"]')
    wait_for_path(driver, "/admin/orders")


def staff_advance(driver, selector, label, status_text):
    click_button(driver, label, find(driver, selector))
    wait_for(driver, lambda current_driver: status_text in current_driver.find_element(By.CSS_SELECTOR, selector).text, message=f"Status not updated: {status_text}")


def staff_deliver_order(driver, order_id):
    # Nhân viên: xác nhận → giao hàng → đã giao; đơn ngân hàng demo không cho sửa tay trạng thái thanh toán
    open_admin_orders(driver)
    selector = admin_order_card(driver, order_id)
    payment_select = find(driver, f"{selector} select.form-select-sm")
    assert not payment_select.is_enabled(), "Trạng thái thanh toán BANK_DEMO chỉ cập nhật từ ngân hàng"
    for label, status in (("Xác nhận đơn", "Đã xác nhận"), ("Giao hàng", "Đang giao hàng"), ("Đã giao hàng", "Đã giao hàng")):
        staff_advance(driver, selector, label, status)


def receive_and_review(driver, order_id):
    click(driver, 'a[href="/orders"]')
    wait_for_path(driver, "/orders")
    label = f"#{order_id}"
    order = history_card(driver, label)
    click_button(driver, "Tôi đã nhận hàng", order)
    accept_alert(driver, "Bạn xác nhận đã nhận đủ hàng?")
    wait_for(driver, lambda current_driver: "Hoàn thành" in card_with_text(current_driver, HISTORY_CARD, label).text)
    click_button(driver, "Đánh giá", card_with_text(driver, HISTORY_CARD, label))
    Select(find(driver, '[name="rating"]')).select_by_value("4")
    fill(driver, 'textarea[name="comment"]', "khá tốt")
    click_button(driver, "Gửi đánh giá")
    wait_for_toast(driver, "Đánh giá sản phẩm thành công")


def update_profile(driver, user):
    # Đổi mật khẩu phải nhập mật khẩu hiện tại: thiếu thì bị chặn, đúng thì lưu thành công
    click(driver, 'a[href="/profile"]')
    wait_for_path(driver, "/profile")
    wait_for(driver, EC.visibility_of_element_located((By.NAME, "fullName")))
    fill(driver, 'input[name="fullName"]', user["fullName"])
    fill(driver, 'input[name="password"]', user["password"])
    fill(driver, 'input[name="confirmPassword"]', user["password"])
    click_button(driver, "Lưu thay đổi")
    wait_for_toast(driver, "Nhập mật khẩu hiện tại")
    fill(driver, 'input[name="currentPassword"]', user["password"])
    click_button(driver, "Lưu thay đổi")
    wait_for_toast(driver, "Cập nhật thông tin tài khoản thành công")


def check_iphone_out_of_stock(driver):
    # iPhone 15 Pro Max bản 512GB có màu hết hàng: nút mua bị khóa
    click(driver, ".navbar-brand-box")
    wait_for_path(driver, "/")
    click_in_card(driver, "iPhone 15 Pro Max", ".product-name")
    wait_for_product_page(driver, "iPhone 15 Pro Max")
    assert version_button(driver, "256GB").get_attribute("aria-pressed") == "true"
    assert find(driver, ".detail-buy-btn").is_enabled()

    choose_version(driver, "512GB")
    sold_out_color_name = next(
        (color.get_attribute("aria-label") for color in color_buttons(driver) if "Hết hàng" in color.text),
        None,
    )
    assert sold_out_color_name, "No sold-out color found for the 512GB version"
    click(driver, f'.detail-options button.option-btn[aria-label="{sold_out_color_name}"]')
    wait_for(
        driver,
        lambda current_driver: any(
            color.get_attribute("aria-label") == sold_out_color_name and color.get_attribute("aria-pressed") == "true"
            for color in color_buttons(current_driver)
        ),
        message=f"Sold-out color was not selected: {sold_out_color_name}",
    )
    buy_button = find(driver, ".detail-buy-btn")
    assert not buy_button.is_enabled()
    assert buy_button.text.strip() == "Hết hàng"
    click(driver, ".breadcrumb a[href='/products']")
    wait_for_path(driver, "/products")


def compare_xiaomi(driver):
    # Lọc Xiaomi, so sánh Xiaomi 14 Ultra và Xiaomi 14 Pro, kiểm tra RAM 16GB/12GB
    click_button(driver, "Xiaomi")
    products = ["Xiaomi 14 Ultra", "Xiaomi 14 Pro"]
    wait_for(
        driver,
        lambda current_driver: [n.text.strip() for n in current_driver.find_elements(By.CSS_SELECTOR, ".product-card .product-name")[:2]] == products,
        message=f"First two products are not: {products}",
    )
    for product_name in products:
        click_in_card(driver, product_name, "button.compare-btn")
    click_button(driver, "So sánh 2 sản phẩm")

    def get_ram_values(current_driver):
        section = current_driver.find_element(By.ID, "quickCompare")
        for row in section.find_elements(By.CSS_SELECTOR, ".compare-row"):
            labels = row.find_elements(By.CSS_SELECTOR, ".compare-label")
            if labels and labels[0].text.strip() == "RAM":
                values = [cell.text.strip() for cell in row.find_elements(By.CSS_SELECTOR, ".compare-cell")[1:]]
                if len(values) == 2 and all(values):
                    return values
        return False

    ram_values = wait_for(driver, get_ram_values, message="RAM values did not appear in the comparison")
    for ram in ("16GB", "12GB"):
        assert any(re.search(rf"\b{ram}\b", value) for value in ram_values), f"{ram} not in: {ram_values}"
    driver.execute_script("document.querySelector('.compare-modal-overlay').click()")
    wait_for(driver, EC.invisibility_of_element_located((By.CSS_SELECTOR, ".compare-modal-overlay")))


def order_from_wishlist(driver, user):
    # Thêm Xiaomi vào yêu thích, chọn mẫu tồn ≥ 2, tăng lên 2, áp SALE10, chuyển khoản thủ công (BANK)
    product_names = wait_for(
        driver,
        lambda current_driver: [n.text.strip() for n in current_driver.find_elements(By.CSS_SELECTOR, ".product-card .product-name")] or False,
        message="No Xiaomi products are listed",
    )
    for index, candidate_name in enumerate(product_names):
        click_in_card(driver, candidate_name, ".product-name")
        wait_for_product_page(driver, candidate_name)
        if has_button(driver, "Yêu thích"):
            click_button(driver, "Yêu thích")
            wait_for(driver, lambda current_driver: has_button(current_driver, "Đã yêu thích"), message=f"Could not add {candidate_name} to wishlist")
        if index < len(product_names) - 1:
            driver.get(f"{BASE_URL}/products")
            wait_for_path(driver, "/products")
            click_button(driver, "Xiaomi")
            wait_for(driver, lambda current_driver: catalog_card_for(current_driver, product_names[index + 1]), message=f"Product not listed: {product_names[index + 1]}")

    click(driver, 'a[href="/wishlist"]')
    wait_for_path(driver, "/wishlist")
    ordered_product_name = None
    for index, candidate_name in enumerate(product_names):
        wishlist_card = wait_for(driver, lambda current_driver: card_with_text(current_driver, ".wishlist-card", candidate_name), message=f"Product not found in wishlist: {candidate_name}")
        click_button(driver, "Thêm vào giỏ", wishlist_card)
        wait_for_product_page(driver, candidate_name)

        if index == 0:
            available = False
            if any("512GB" in button.text for button in version_buttons(driver)):
                choose_version(driver, "512GB")
                white_color = next((c for c in color_buttons(driver) if re.search("trắng|white", c.get_attribute("aria-label"), re.I)), None)
                if white_color is not None:
                    click_element(driver, white_color)
                    available = find(driver, ".detail-buy-btn").is_enabled()
        else:
            available = select_available_variant(driver)
        if not available:
            driver.back()
            wait_for_path(driver, "/wishlist")
            continue

        buy_now(driver)
        open_cart(driver)
        cart_card = wait_for(driver, lambda current_driver: card_with_text(current_driver, "main .card", candidate_name))
        wait_for(driver, lambda _: cart_item_quantity(driver, candidate_name) == "1")
        stock_match = re.search(r"Tồn kho:\s*(\d+)", cart_card.text)
        assert stock_match, f"Could not read stock for {candidate_name}"
        if int(stock_match.group(1)) < 2:
            click_button(driver, "Xóa", cart_card)
            accept_alert(driver, "Bạn có chắc muốn xóa sản phẩm này không?")
            wait_for(
                driver,
                lambda current_driver: not any(candidate_name in c.text for c in current_driver.find_elements(By.CSS_SELECTOR, "main .card")),
                message=f"Could not remove low-stock item: {candidate_name}",
            )
            driver.get(f"{BASE_URL}/wishlist")
            wait_for_path(driver, "/wishlist")
            continue

        click_button(driver, "+", cart_card)
        wait_for(driver, lambda _: cart_item_quantity(driver, candidate_name) == "2")
        ordered_product_name = candidate_name
        break
    assert ordered_product_name, "No Xiaomi product has enough stock for quantity 2"

    go_to_checkout(driver)
    fill(driver, 'input[placeholder*="SALE"]', "SALE10")
    click_button(driver, "Áp dụng")
    wait_for_toast(driver, "Áp dụng mã SALE10 thành công")
    Select(find(driver, 'select[name="paymentMethod"]')).select_by_value("BANK")
    fill(driver, 'textarea[name="address"]', user["address"])
    click_button(driver, "Xác nhận đặt hàng")
    wait_for_toast(driver, "Đặt hàng thành công")
    wait_for_path(driver, "/orders")

    order = history_card(driver, ordered_product_name)
    for text in ("Chuyển khoản ngân hàng", "SALE10", user["address"]):
        assert text in order.text
    row = next(r for r in order.find_elements(By.CSS_SELECTOR, "tbody tr") if ordered_product_name in r.text)
    assert row.find_elements(By.TAG_NAME, "td")[3].text.strip() == "2"
    return order_id_from_history_card(order)


def cancel_order(driver, order_id):
    label = f"#{order_id}"
    click_button(driver, "Hủy đơn hàng", card_with_text(driver, HISTORY_CARD, label))
    fill(driver, 'textarea[placeholder="Nhập lý do hủy đơn hàng..."]', "nhầm số lượng")
    click_button(driver, "Xác nhận hủy đơn")
    wait_for_toast(driver, "Đã hủy đơn")

    def cancelled(current_driver):
        text = card_with_text(current_driver, HISTORY_CARD, label).text
        return "Đã hủy" in text and "nhầm số lượng" in text

    wait_for(driver, cancelled, message=f"Order {label} was not cancelled")


# ---------------------------------------------------------------------------
# TEST 1 — Hành trình đầy đủ (xây dựng lại từ kịch bản cũ, thêm OTP và ngân hàng demo)
# ---------------------------------------------------------------------------

def test_customer_purchase_with_otp_bank_payment_staff_delivery_and_second_order_cancel(driver, mailbox, customer):
    product_name = add_samsung_to_cart(driver)
    checkout_as_guest(driver)

    register_with_otp(driver, mailbox, customer)
    login(driver, mailbox, customer["username"], customer["password"], "/")
    first_order_id = place_bank_demo_order_and_pay(driver, mailbox, product_name)

    logout(driver)
    login(driver, mailbox, STAFF_USERNAME, STAFF_PASSWORD, "/admin")
    staff_deliver_order(driver, first_order_id)

    logout(driver)
    login(driver, mailbox, customer["email"], customer["password"], "/")
    receive_and_review(driver, first_order_id)
    update_profile(driver, customer)

    check_iphone_out_of_stock(driver)
    compare_xiaomi(driver)
    second_order_id = order_from_wishlist(driver, customer)
    cancel_order(driver, second_order_id)


# ---------------------------------------------------------------------------
# TEST 2–4 — Bảo mật đăng ký / đăng nhập bằng OTP email
# ---------------------------------------------------------------------------

def test_register_otp_resend_invalidates_old_code_and_back_keeps_form(driver, mailbox, customer):
    fill_register_form(driver, customer)
    first_challenge = otp_challenge_id(driver)
    old_code = mailbox.code_for(first_challenge)

    click(driver, tid("otp-back"))
    assert find(driver, 'input[name="email"]').get_attribute("value") == customer["email"], "Quay lại phải giữ dữ liệu form"
    click_button(driver, "Đăng ký")
    second_challenge = otp_challenge_id(driver)
    assert second_challenge != first_challenge
    submit_otp_expect_error(driver, old_code, "không đúng")  # mã của phiên cũ bị từ chối

    # Gửi lại mã: chờ hết thời gian chờ (server:test đặt 2 giây), mã trước đó mất hiệu lực.
    code_before_resend = mailbox.code_for(second_challenge)
    click(driver, tid("otp-resend") + ":enabled")
    wait_for_text(driver, tid("otp-info"), "Đã gửi mã mới")
    submit_otp_expect_error(driver, code_before_resend, "không đúng")
    complete_otp(driver, mailbox, exclude=(code_before_resend,))
    accept_alert(driver, "Đăng ký thành công")
    wait_for_path(driver, "/login")


def test_register_duplicate_email_is_rejected_before_sending_otp(driver, mailbox, registered_customer):
    duplicate = {**registered_customer, "username": registered_customer["username"] + "_2"}
    sent_before = mailbox.count(to=duplicate["email"], purpose="register")
    fill_register_form(driver, duplicate)
    wait_for_text(driver, tid("register-error"), "đã tồn tại")
    assert not driver.find_elements(By.CSS_SELECTOR, OTP_STEP)
    assert mailbox.count(to=duplicate["email"], purpose="register") == sent_before, "Không gửi OTP khi email đã tồn tại"


def test_login_requires_password_then_otp_and_locks_after_five_wrong_codes(driver, mailbox, registered_customer):
    user = registered_customer
    driver.get(f"{BASE_URL}/login")
    sent_before = mailbox.count(to=user["email"], purpose="login")
    submit_login_form(driver, user["username"], "sai-mat-khau")
    wait_for_text(driver, tid("login-error"), "không đúng")
    assert mailbox.count(to=user["email"], purpose="login") == sent_before, "Sai mật khẩu thì không gửi OTP"

    fill(driver, 'input[name="password"]', user["password"])
    click_login_submit(driver)
    challenge = otp_challenge_id(driver)
    assert not local_storage(driver, "authToken"), "Chưa nhập OTP thì chưa có phiên đăng nhập"
    for attempt in range(5):
        expected = "quá số lần" if attempt == 4 else f"Còn {4 - attempt} lần thử"
        submit_otp_expect_error(driver, "000000", expected)
    correct = mailbox.code_for(challenge)
    submit_otp_expect_error(driver, correct, "quá số lần")  # đã khóa: mã đúng cũng bị từ chối
    assert not local_storage(driver, "authToken")

    click(driver, tid("otp-resend") + ":enabled")
    wait_for_text(driver, tid("otp-info"), "Đã gửi mã mới")
    complete_otp(driver, mailbox, exclude=(correct,))
    accept_alert(driver, "Đăng nhập thành công")
    wait_for_path(driver, "/")
    assert local_storage(driver, "authToken")


# ---------------------------------------------------------------------------
# TEST 5–6 — Thanh toán qua ngân hàng giả lập
# ---------------------------------------------------------------------------

def test_bank_payment_errors_do_not_log_out_and_retry_succeeds(driver, mailbox, registered_customer):
    driver.get(f"{BASE_URL}/login")
    login(driver, mailbox, registered_customer["username"], registered_customer["password"], "/")
    add_samsung_to_cart(driver)
    checkout(driver, "bank-errors", "BANK_DEMO")
    first_payment_path = wait_for_bank_page(driver)

    # Sai mật khẩu ngân hàng: báo lỗi trong trang, KHÔNG làm khách bị đăng xuất khỏi cửa hàng.
    bank_login(driver, (BANK_ACCOUNT[0], "sai-mat-khau"))
    wait_for_text(driver, tid("bank-error"), "không đúng")
    assert urlparse(driver.current_url).path == first_payment_path
    assert local_storage(driver, "authToken"), "Lỗi ngân hàng không được xóa phiên cửa hàng"

    bank_login(driver, BANK_LOCKED_ACCOUNT)
    wait_for_text(driver, tid("bank-error"), "đang bị khóa")

    bank_login_ok(driver, BANK_POOR_ACCOUNT)
    bank_confirm(driver)
    wait_for_text(driver, tid("bank-error"), "Số dư tài khoản không đủ")

    click(driver, tid("bank-switch-account"))
    bank_login_ok(driver, BANK_ACCOUNT)
    bank_confirm(driver)
    wait_for_otp_step(driver)
    for left in (2, 1):
        submit_otp_expect_error(driver, "000000", f"Còn {left} lần thử")
    submit_otp(driver, "000000")
    wait_for_payment_result(driver, "failed")
    assert "sai OTP" in find(driver, tid("pay-result")).text

    click(driver, tid("pay-retry") + ":enabled")
    retry_path = wait_for_path_matching(driver, r"/pay/[0-9a-f]{32}")
    assert retry_path != first_payment_path, "Thanh toán lại phải tạo giao dịch mới"
    reference = pay_with_sandbox_bank(driver, mailbox)
    back_to_orders_from_bank(driver)
    order = history_card(driver, "bank-errors")
    assert "Đã thanh toán" in order.text and reference in order.text


def test_unpaid_bank_demo_order_cannot_ship_until_customer_pays(driver, mailbox, registered_customer):
    user = registered_customer
    driver.get(f"{BASE_URL}/login")
    login(driver, mailbox, user["username"], user["password"], "/")
    add_samsung_to_cart(driver)
    checkout(driver, "bank-unpaid", "BANK_DEMO")
    wait_for_bank_page(driver)
    click(driver, tid("bank-cancel") + ":enabled")
    wait_for_payment_result(driver, "cancelled")
    back_to_orders_from_bank(driver)
    order = history_card(driver, "bank-unpaid")
    assert "Chưa thanh toán" in order.text and has_button(order, "Thanh toán ngay")
    order_id = order_id_from_history_card(order)

    logout(driver)
    login(driver, mailbox, STAFF_USERNAME, STAFF_PASSWORD, "/admin")
    open_admin_orders(driver)
    selector = admin_order_card(driver, order_id)
    staff_advance(driver, selector, "Xác nhận đơn", "Đã xác nhận")
    card = find(driver, selector)
    assert not button_with_text(card, "Giao hàng").is_enabled(), "Chưa thanh toán thì chưa được giao"
    assert find(driver, tid("awaiting-bank-payment"), card).text == "Chờ khách thanh toán"

    logout(driver)
    login(driver, mailbox, user["username"], user["password"], "/")
    open_orders(driver)
    click_button(driver, "Thanh toán ngay", history_card(driver, f"#{order_id}"))
    pay_with_sandbox_bank(driver, mailbox)

    logout_from_bank_page(driver)
    login(driver, mailbox, STAFF_USERNAME, STAFF_PASSWORD, "/admin")
    open_admin_orders(driver)
    selector = admin_order_card(driver, order_id)
    assert "Đã thanh toán" in find(driver, selector).text
    staff_advance(driver, selector, "Giao hàng", "Đang giao hàng")


def logout_from_bank_page(driver):
    back_to_orders_from_bank(driver)
    logout(driver)
