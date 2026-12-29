import nodemailer from 'nodemailer';
import { type DB, type Row, nowIso } from '../db/index.ts';
import { type Locale, toLocale } from './locale.ts';

// E-mail goes through a queue (mail_outbox): requests never wait for the mail
// server, and failed sends are retried with growing delays (NFR-11).
// Every text lives in the template table below, in every language (NFR-8).

export type MailTemplate =
  | 'verify_email'
  | 'account_exists'
  | 'reset_password'
  | 'password_changed'
  | 'change_email'
  | 'email_changed'
  | 'new_device'
  | 'account_deleted';

type Data = Record<string, string>;

const TEMPLATES: Record<MailTemplate, Record<Locale, { subject: string; text: (d: Data) => string }>> = {
  verify_email: {
    th: { subject: 'ยืนยันอีเมลสำหรับ note_me', text: (d) => `ยินดีต้อนรับสู่ note_me\n\nกดลิงก์นี้เพื่อยืนยันอีเมลและเริ่มใช้งาน (ลิงก์ใช้ได้ 24 ชั่วโมง):\n${d.link}\n\nถ้าคุณไม่ได้สมัคร ไม่ต้องทำอะไร บัญชีที่ไม่ยืนยันจะถูกลบเอง` },
    en: { subject: 'Confirm your e-mail for note_me', text: (d) => `Welcome to note_me\n\nOpen this link to confirm your e-mail and start (valid for 24 hours):\n${d.link}\n\nIf you did not sign up, ignore this mail; unconfirmed accounts are deleted automatically.` },
    ja: { subject: 'note_me メールアドレスの確認', text: (d) => `note_meへようこそ\n\n次のリンクを開いてメールアドレスを確認し、利用を始めてください（24時間有効）：\n${d.link}\n\nお心当たりがない場合は、このメールを無視してください。確認されなかったアカウントは自動で削除されます。` },
  },
  account_exists: {
    th: { subject: 'มีคนพยายามสมัคร note_me ด้วยอีเมลของคุณ', text: (d) => `มีการสมัครสมาชิกด้วยอีเมลนี้ แต่คุณมีบัญชีอยู่แล้ว\n\nถ้าเป็นคุณ เข้าสู่ระบบได้ที่: ${d.login}\nถ้าลืมรหัสผ่าน: ${d.forgot}\n\nถ้าไม่ใช่คุณ ไม่ต้องทำอะไร บัญชีของคุณปลอดภัย` },
    en: { subject: 'Someone tried to sign up to note_me with your e-mail', text: (d) => `Someone signed up with this e-mail, but you already have an account.\n\nIf it was you, sign in at: ${d.login}\nForgot your password: ${d.forgot}\n\nIf it was not you, no action is needed; your account is safe.` },
    ja: { subject: 'あなたのメールアドレスでnote_meに登録しようとした人がいます', text: (d) => `このメールアドレスで新規登録がありましたが、すでにアカウントをお持ちです。\n\nご本人の場合は、こちらからログインしてください：${d.login}\nパスワードをお忘れの場合：${d.forgot}\n\nお心当たりがない場合も、対応は必要ありません。アカウントは安全です。` },
  },
  reset_password: {
    th: { subject: 'ตั้งรหัสผ่านใหม่สำหรับ note_me', text: (d) => `กดลิงก์นี้เพื่อตั้งรหัสผ่านใหม่ (ใช้ได้ 1 ชั่วโมง ครั้งเดียว):\n${d.link}\n\nถ้าคุณไม่ได้ขอ ไม่ต้องทำอะไร รหัสผ่านเดิมยังใช้ได้` },
    en: { subject: 'Reset your note_me password', text: (d) => `Open this link to set a new password (valid once, for 1 hour):\n${d.link}\n\nIf you did not ask for this, ignore this mail; your password is unchanged.` },
    ja: { subject: 'note_me パスワードの再設定', text: (d) => `次のリンクを開いて新しいパスワードを設定してください（1時間以内に1回のみ有効）：\n${d.link}\n\nお心当たりがない場合は、このメールを無視してください。今のパスワードはそのまま使えます。` },
  },
  password_changed: {
    th: { subject: 'รหัสผ่าน note_me ของคุณถูกเปลี่ยน', text: () => 'รหัสผ่านบัญชีของคุณเพิ่งถูกเปลี่ยน และอุปกรณ์อื่นถูกออกจากระบบแล้ว\n\nถ้าไม่ใช่คุณ ให้ตั้งรหัสใหม่ทันทีด้วย "ลืมรหัสผ่าน"' },
    en: { subject: 'Your note_me password was changed', text: () => 'The password of your account was just changed and other devices were signed out.\n\nIf this was not you, reset it now with "Forgot password".' },
    ja: { subject: 'note_meのパスワードが変更されました', text: () => 'アカウントのパスワードが変更され、ほかの端末はログアウトされました。\n\nお心当たりがない場合は、「パスワードをお忘れですか？」からすぐに再設定してください。' },
  },
  change_email: {
    th: { subject: 'ยืนยันอีเมลใหม่สำหรับ note_me', text: (d) => `กดลิงก์นี้เพื่อใช้อีเมลนี้กับบัญชี note_me ของคุณ (ใช้ได้ 24 ชั่วโมง):\n${d.link}` },
    en: { subject: 'Confirm your new e-mail for note_me', text: (d) => `Open this link to use this e-mail for your note_me account (valid for 24 hours):\n${d.link}` },
    ja: { subject: 'note_me 新しいメールアドレスの確認', text: (d) => `次のリンクを開くと、このメールアドレスをnote_meのアカウントで使えるようになります（24時間有効）：\n${d.link}` },
  },
  email_changed: {
    th: { subject: 'อีเมลของบัญชี note_me ถูกเปลี่ยน', text: (d) => `อีเมลของบัญชีคุณถูกเปลี่ยนเป็น ${d.new_email}\n\nถ้าไม่ใช่คุณ กรุณาติดต่อผู้ดูแลระบบทันที` },
    en: { subject: 'The e-mail of your note_me account was changed', text: (d) => `The e-mail of your account was changed to ${d.new_email}.\n\nIf this was not you, contact the administrator right away.` },
    ja: { subject: 'note_meのメールアドレスが変更されました', text: (d) => `アカウントのメールアドレスが ${d.new_email} に変更されました。\n\nお心当たりがない場合は、すぐに管理者へご連絡ください。` },
  },
  new_device: {
    th: { subject: 'มีการเข้าสู่ระบบ note_me จากอุปกรณ์ใหม่', text: (d) => `มีการเข้าสู่ระบบบัญชีของคุณจาก: ${d.device}\nเวลา: ${d.time}\n\nถ้าไม่ใช่คุณ ให้เปลี่ยนรหัสผ่านและเตะอุปกรณ์นั้นออกในหน้าตั้งค่า` },
    en: { subject: 'New sign-in to note_me', text: (d) => `Your account was signed in from: ${d.device}\nTime: ${d.time}\n\nIf this was not you, change your password and sign that device out in Settings.` },
    ja: { subject: '新しい端末からnote_meにログインがありました', text: (d) => `次の端末からあなたのアカウントにログインがありました：${d.device}\n日時：${d.time}\n\nお心当たりがない場合は、パスワードを変更し、設定画面でその端末をログアウトしてください。` },
  },
  account_deleted: {
    th: { subject: 'บัญชี note_me ของคุณถูกลบแล้ว', text: () => 'บัญชีและข้อมูลทั้งหมดของคุณถูกลบแล้ว ข้อมูลในไฟล์สำรองของระบบจะหมดไปตามรอบการเก็บ (ไม่เกิน 8 สัปดาห์)' },
    en: { subject: 'Your note_me account was deleted', text: () => 'Your account and all its data were deleted. Copies in system backups expire with the backup cycle (at most 8 weeks).' },
    ja: { subject: 'note_meのアカウントを削除しました', text: () => 'アカウントとすべてのデータを削除しました。システムのバックアップに残るコピーは、保存期間が過ぎると消えます（最長8週間）。' },
  },
};

export interface SentMail {
  to: string;
  subject: string;
  text: string;
  template: MailTemplate;
  data: Data;
}

export type Transport = (mail: SentMail) => Promise<void>;

/** Builds the transport from MAIL_TRANSPORT: smtp(s)://… or "log". */
export function createTransport(spec: string, from: string, log: (msg: string) => void): Transport {
  if (spec.startsWith('smtp://') || spec.startsWith('smtps://')) {
    const t = nodemailer.createTransport(spec);
    return async (m) => {
      await t.sendMail({ from, to: m.to, subject: m.subject, text: m.text });
    };
  }
  // Development: the mail (with its link) appears in the server log.
  return async (m) => log(`[mail] to=${m.to} subject="${m.subject}"\n${m.text}`);
}

const MAX_ATTEMPTS = 8;

export function createMailer(db: DB, transport: Transport) {
  return {
    async enqueue(to: string, template: MailTemplate, locale: string, data: Data = {}): Promise<void> {
      const now = nowIso();
      await db.prepare('INSERT INTO mail_outbox (to_addr, template, locale, data, next_attempt_at, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        to, template, toLocale(locale), JSON.stringify(data), now, now,
      );
    },

    render(template: MailTemplate, locale: string, data: Data): { subject: string; text: string } {
      const t = TEMPLATES[template][toLocale(locale)];
      return { subject: t.subject, text: t.text(data) };
    },

    /** Scheduled: sends what is due; failures are retried later. */
    async flush(now = new Date()): Promise<string> {
      const due = await db
        .prepare('SELECT * FROM mail_outbox WHERE sent_at IS NULL AND attempts < ? AND next_attempt_at <= ? ORDER BY id LIMIT 50')
        .all(MAX_ATTEMPTS, now.toISOString()) as Row[];
      let sent = 0;
      let failed = 0;
      for (const r of due) {
        // Claimed first, so two processes never send the same mail; a crash here means another try in 5 minutes.
        const claimed = await db
          .prepare('UPDATE mail_outbox SET next_attempt_at = ? WHERE id = ? AND sent_at IS NULL AND next_attempt_at = ?')
          .run(new Date(now.getTime() + 5 * 60_000).toISOString(), r.id, r.next_attempt_at);
        if (!claimed.changes) continue;
        const data = JSON.parse(String(r.data)) as Data;
        const { subject, text } = this.render(r.template as MailTemplate, String(r.locale), data);
        try {
          await transport({ to: String(r.to_addr), subject, text, template: r.template as MailTemplate, data });
          // Links carry secrets: once sent, the stored copy of the data is dropped.
          await db.prepare("UPDATE mail_outbox SET sent_at = ?, data = '{}', last_error = NULL WHERE id = ?").run(nowIso(), r.id);
          sent++;
        } catch (err) {
          const attempts = Number(r.attempts) + 1;
          const next = new Date(now.getTime() + Math.min(60_000 * 2 ** attempts, 6 * 3600_000)).toISOString();
          await db.prepare('UPDATE mail_outbox SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?').run(
            attempts, next, String(err instanceof Error ? err.message : err).slice(0, 500), r.id,
          );
          failed++;
        }
      }
      // Sent mail older than 30 days is removed.
      await db.prepare('DELETE FROM mail_outbox WHERE sent_at IS NOT NULL AND sent_at < ?').run(new Date(now.getTime() - 30 * 86_400_000).toISOString());
      return `sent=${sent} failed=${failed}`;
    },
  };
}

export type Mailer = ReturnType<typeof createMailer>;
