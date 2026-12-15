// One error format across the API. Codes are language-neutral; the message
// is a convenience in the user's language.

const MESSAGES: Record<string, { th: string; en: string }> = {
  AUTH_REQUIRED: { th: 'กรุณาเข้าสู่ระบบ', en: 'Please sign in' },
  AUTH_INVALID_CREDENTIALS: { th: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง', en: 'Incorrect e-mail or password' },
  AUTH_RATE_LIMITED: { th: 'ลองหลายครั้งเกินไป กรุณารอสักครู่', en: 'Too many attempts, please wait' },
  EMAIL_NOT_VERIFIED: { th: 'กรุณายืนยันอีเมลก่อนเข้าใช้งาน', en: 'Please confirm your e-mail first' },
  ACCOUNT_SUSPENDED: { th: 'บัญชีนี้ถูกระงับ กรุณาติดต่อผู้ดูแลระบบ', en: 'This account is suspended; contact the administrator' },
  REGISTRATION_CLOSED: { th: 'ขณะนี้ปิดรับสมัครสมาชิก', en: 'Sign-up is closed' },
  INVITE_INVALID: { th: 'รหัสเชิญไม่ถูกต้องหรือหมดอายุ', en: 'Invalid or expired invite code' },
  CAPTCHA_FAILED: { th: 'ยืนยันว่าไม่ใช่บอทไม่สำเร็จ ลองใหม่อีกครั้ง', en: 'Bot check failed, please try again' },
  TOKEN_INVALID: { th: 'ลิงก์ไม่ถูกต้อง หมดอายุ หรือถูกใช้ไปแล้ว', en: 'This link is invalid, expired or already used' },
  USER_EXISTS: { th: 'มีบัญชีที่ใช้อีเมลนี้แล้ว', en: 'An account with this e-mail exists' },
  QUOTA_EXCEEDED: { th: 'พื้นที่ของบัญชีเต็มแล้ว', en: 'Your account has reached its storage limit' },
  CSRF_HEADER_MISSING: { th: 'คำขอไม่ถูกต้อง', en: 'Invalid request' },
  PASSWORD_WEAK: { th: 'รหัสผ่านไม่ปลอดภัยพอ', en: 'Password is not strong enough' },
  PASSWORD_WRONG_CURRENT: { th: 'รหัสผ่านเดิมไม่ถูกต้อง', en: 'Current password is incorrect' },
  VALIDATION_FAILED: { th: 'ข้อมูลไม่ถูกต้อง', en: 'Invalid data' },
  NOT_FOUND: { th: 'ไม่พบข้อมูล', en: 'Not found' },
  NOT_IN_TRASH: { th: 'โน้ตนี้ไม่ได้อยู่ในถังขยะ', en: 'This note is not in the trash' },
  PAYLOAD_TOO_LARGE: { th: 'ข้อมูลใหญ่เกินไป', en: 'Payload too large' },
  IMPORT_INVALID: { th: 'ไฟล์นำเข้าไม่ถูกต้อง', en: 'Invalid import file' },
  FEATURE_DISABLED: { th: 'ฟีเจอร์นี้ถูกปิดอยู่', en: 'This feature is disabled' },
  SSO_CLIENT_INVALID: { th: 'แอปที่ขอเข้าสู่ระบบไม่ได้ลงทะเบียนไว้', en: 'The app asking to sign in is not registered' },
  SSO_REDIRECT_INVALID: { th: 'ที่อยู่ปลายทางของแอปไม่ถูกต้อง', en: 'The app\'s return address is not allowed' },
  SSO_CODE_INVALID: { th: 'รหัสเข้าสู่ระบบไม่ถูกต้องหรือหมดอายุ', en: 'Invalid or expired sign-in code' },
  LINKED_APP_UNAVAILABLE: { th: 'ติดต่อแอปที่เชื่อมไว้ไม่ได้ ลองอีกครั้ง', en: "Couldn't reach the linked app, please try again" },
  LINKED_ACCOUNT_MISSING: { th: 'ยังไม่ได้เปิดแอปที่เชื่อมไว้ด้วยบัญชีนี้ เปิดแอปนั้นสักครั้งก่อน', en: 'Open the linked app once with this account first' },
  INTERNAL: { th: 'เกิดข้อผิดพลาดในระบบ', en: 'Internal error' },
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
  return locale === 'en' ? m.en : m.th;
}

export function errorBody(code: string, locale: string, fields: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
  return { error: { code, message: messageFor(code, locale), fields, ...extra } };
}
