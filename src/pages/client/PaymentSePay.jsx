import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import api from '../../services/api'
import { formatPrice } from '../../utils/formatPrice'
import { messageOf } from '../../services/operations'

function PaymentSePay() {
  const { intentId } = useParams()
  const [intent, setIntent] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const { data } = await api.get(`/payments/sepay/intents/${intentId}`)
        if (active) setIntent(data)
      } catch (err) {
        if (active) setError(messageOf(err))
      }
    }
    load()
    const timer = window.setInterval(load, 5000)
    return () => { active = false; window.clearInterval(timer) }
  }, [intentId])

  return (
    <main className="container my-4" data-testid="sepay-payment-page">
      <div className="row justify-content-center">
        <div className="col-md-7 col-lg-6">
          <div className="card shadow-sm">
            <div className="card-header d-flex justify-content-between align-items-center">
              <strong>Thanh toán chuyển khoản SePay/VietQR</strong>
              <span className="badge bg-primary">Tự động</span>
            </div>
            <div className="card-body text-center">
              {!intent && !error && <p className="text-muted">Đang tải mã QR...</p>}
              {error && <div className="alert alert-danger" data-testid="sepay-error">{error}</div>}
              {intent && (
                <>
                  {intent.status === 'paid' ? (
                    <div className="alert alert-success" data-testid="sepay-paid">
                      <h5 className="mb-1">Thanh toán thành công</h5>
                      {intent.paymentRef && <small>Mã giao dịch: {intent.paymentRef}</small>}
                    </div>
                  ) : (
                    <>
                      <img
                        src={intent.qrUrl}
                        alt="QR VietQR thanh toán đơn hàng"
                        className="img-fluid mb-3"
                        style={{ maxWidth: '320px' }}
                        data-testid="sepay-qr"
                      />
                      <p className="mb-1">Mã đơn: <strong data-testid="sepay-code">{intent.code}</strong></p>
                      <p className="mb-1">Số tiền: <strong className="text-danger" data-testid="sepay-amount">{formatPrice(intent.amount)}</strong></p>
                      {intent.accountName && <p className="mb-1">Chủ tài khoản: <strong>{intent.accountName}</strong></p>}
                      {intent.accountNumber && <p className="mb-3">Số tài khoản: <strong>{intent.accountNumber}</strong></p>}
                      <div className="alert alert-info py-2 mb-3">
                        Đơn chỉ chuyển sang đã thanh toán sau khi SePay gửi webhook hợp lệ. Nút đã chuyển khoản không tự xác nhận.
                      </div>
                    </>
                  )}
                  <Link to="/orders" className="btn btn-outline-secondary" data-testid="sepay-back-orders">Xem đơn hàng</Link>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </main>
  )
}

export default PaymentSePay
