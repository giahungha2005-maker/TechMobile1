// Cấu hình axios gọi API từ json-server
import axios from 'axios'
import { apiBaseUrl } from './apiBase'

const api = axios.create({
  baseURL: apiBaseUrl
})

api.interceptors.request.use(config => {
  const token = localStorage.getItem('authToken')
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

api.interceptors.response.use(response => response, error => {
  if (error.response?.status === 401 && !error.config?.url?.startsWith('/auth/')) {
    localStorage.removeItem('authToken')
    localStorage.removeItem('currentUser')
    if (window.location.pathname !== '/login') window.location.assign('/login')
  }
  return Promise.reject(error)
})

export default api
