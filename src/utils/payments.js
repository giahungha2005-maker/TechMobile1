import api from '../services/api'

export const PAYMENT_METHOD_TEXT = {
  COD: 'Thanh toán khi nhận hàng (COD)',
  BANK: 'Chuyển khoản ngân hàng',
  BANK_DEMO: 'Ngân hàng demo (TechBank Sandbox)'
}

export const paymentMethodText = method => PAYMENT_METHOD_TEXT[method] || method || 'Không rõ'

// Tạo (hoặc dùng lại) giao dịch ngân hàng demo cho đơn và trả về đường dẫn trang thanh toán.
export const createBankDemoPayment = async orderId => {
  const { data } = await api.post('/payments/intents', { orderId })
  return `/pay/${data.id}`
}
