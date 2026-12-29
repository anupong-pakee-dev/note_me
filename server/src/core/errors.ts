// One error format across the API. Codes are language-neutral; the message
// is a convenience in the user's language.

import { type Locale, toLocale } from './locale.ts';

const MESSAGES: Record<string, Record<Locale, string>> = {
  AUTH_REQUIRED: { th: 'กรุณาเข้าสู่ระบบ', en: 'Please sign in', ja: 'ログインしてください' },
  AUTH_INVALID_CREDENTIALS: { th: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง', en: 'Incorrect e-mail or password', ja: 'メールアドレスまたはパスワードが正しくありません' },
  AUTH_RATE_LIMITED: { th: 'ลองหลายครั้งเกินไป กรุณารอสักครู่', en: 'Too many attempts, please wait', ja: '試行回数が多すぎます。しばらくお待ちください' },
  EMAIL_NOT_VERIFIED: { th: 'กรุณายืนยันอีเมลก่อนเข้าใช้งาน', en: 'Please confirm your e-mail first', ja: '先にメールアドレスの確認を済ませてください' },
  ACCOUNT_SUSPENDED: { th: 'บัญชีนี้ถูกระงับ กรุณาติดต่อผู้ดูแลระบบ', en: 'This account is suspended; contact the administrator', ja: 'このアカウントは停止されています。管理者にお問い合わせください' },
  REGISTRATION_CLOSED: { th: 'ขณะนี้ปิดรับสมัครสมาชิก', en: 'Sign-up is closed', ja: '現在、新規登録は受け付けていません' },
  INVITE_INVALID: { th: 'รหัสเชิญไม่ถูกต้องหรือหมดอายุ', en: 'Invalid or expired invite code', ja: '招待コードが正しくないか、期限が切れています' },
  CAPTCHA_FAILED: { th: 'ยืนยันว่าไม่ใช่บอทไม่สำเร็จ ลองใหม่อีกครั้ง', en: 'Bot check failed, please try again', ja: 'ロボットではないことを確認できませんでした。もう一度お試しください' },
  TOKEN_INVALID: { th: 'ลิงก์ไม่ถูกต้อง หมดอายุ หรือถูกใช้ไปแล้ว', en: 'This link is invalid, expired or already used', ja: 'このリンクは無効か、期限切れ、または使用済みです' },
  USER_EXISTS: { th: 'มีบัญชีที่ใช้อีเมลนี้แล้ว', en: 'An account with this e-mail exists', ja: 'このメールアドレスのアカウントはすでにあります' },
  QUOTA_EXCEEDED: { th: 'พื้นที่ของบัญชีเต็มแล้ว', en: 'Your account has reached its storage limit', ja: 'アカウントの保存容量がいっぱいです' },
  CSRF_HEADER_MISSING: { th: 'คำขอไม่ถูกต้อง', en: 'Invalid request', ja: 'リクエストが正しくありません' },
  PASSWORD_WEAK: { th: 'รหัสผ่านไม่ปลอดภัยพอ', en: 'Password is not strong enough', ja: 'パスワードの安全性が足りません' },
  PASSWORD_WRONG_CURRENT: { th: 'รหัสผ่านเดิมไม่ถูกต้อง', en: 'Current password is incorrect', ja: '現在のパスワードが正しくありません' },
  VALIDATION_FAILED: { th: 'ข้อมูลไม่ถูกต้อง', en: 'Invalid data', ja: '入力内容が正しくありません' },
  NOT_FOUND: { th: 'ไม่พบข้อมูล', en: 'Not found', ja: '見つかりません' },
  NOT_IN_TRASH: { th: 'โน้ตนี้ไม่ได้อยู่ในถังขยะ', en: 'This note is not in the trash', ja: 'このノートはゴミ箱にありません' },
  PAYLOAD_TOO_LARGE: { th: 'ข้อมูลใหญ่เกินไป', en: 'Payload too large', ja: 'データが大きすぎます' },
  IMPORT_INVALID: { th: 'ไฟล์นำเข้าไม่ถูกต้อง', en: 'Invalid import file', ja: '読み込むファイルが正しくありません' },
  FEATURE_DISABLED: { th: 'ฟีเจอร์นี้ถูกปิดอยู่', en: 'This feature is disabled', ja: 'この機能は現在使えません' },
  SSO_CLIENT_INVALID: { th: 'แอปที่ขอเข้าสู่ระบบไม่ได้ลงทะเบียนไว้', en: 'The app asking to sign in is not registered', ja: 'ログインを求めているアプリは登録されていません' },
  SSO_REDIRECT_INVALID: { th: 'ที่อยู่ปลายทางของแอปไม่ถูกต้อง', en: 'The app\'s return address is not allowed', ja: 'アプリの戻り先アドレスが許可されていません' },
  SSO_CODE_INVALID: { th: 'รหัสเข้าสู่ระบบไม่ถูกต้องหรือหมดอายุ', en: 'Invalid or expired sign-in code', ja: 'ログインコードが正しくないか、期限が切れています' },
  LINKED_APP_UNAVAILABLE: { th: 'ติดต่อแอปที่เชื่อมไว้ไม่ได้ ลองอีกครั้ง', en: "Couldn't reach the linked app, please try again", ja: '連携アプリに接続できません。もう一度お試しください' },
  LINKED_ACCOUNT_MISSING: { th: 'ยังไม่ได้เปิดแอปที่เชื่อมไว้ด้วยบัญชีนี้ เปิดแอปนั้นสักครั้งก่อน', en: 'Open the linked app once with this account first', ja: '先に連携アプリをこのアカウントで一度開いてください' },
  INTERNAL: { th: 'เกิดข้อผิดพลาดในระบบ', en: 'Internal error', ja: 'システムエラーが発生しました' },
};

export class AppError extends Error {
  status: number;
  code: string;
  fields: Record<string, string>;
  extra: Record<string, unknown>;

  constructor(status: number, code: string, fields: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.extra = extra;
  }
}

export function messageFor(code: string, locale: string): string {
  const m = MESSAGES[code] ?? MESSAGES.INTERNAL!;
  return m[toLocale(locale)];
}

export function errorBody(code: string, locale: string, fields: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
  return { error: { code, message: messageFor(code, locale), fields, ...extra } };
}
