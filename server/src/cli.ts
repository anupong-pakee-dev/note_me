import fs from 'node:fs';
import { loadConfig } from './config.ts';
import { openDb } from './db/index.ts';
import { migrate, rollback } from './db/migrate.ts';
import { createAuthService } from './modules/auth/service.ts';
import { createMailer, createTransport } from './core/mailer.ts';
import { PLACEHOLDER_EMAIL } from './db/migrations/002_multi_user.ts';
import { PASSWORD_MIN, passwordProblem } from './modules/auth/password.ts';
import { createSearchService } from './modules/search/service.ts';
import { EventBus } from './core/events.ts';
import { listBackups, restoreBackup, runBackup } from './modules/data/backup.ts';
import { AppError } from './core/errors.ts';

const HELP = `note_me — คำสั่งดูแลระบบ (server CLI)

ผู้ใช้
  create-user <email> [--password-stdin] [--locale th|en]   สร้างบัญชีที่ยืนยันอีเมลแล้ว (เช่น บัญชีแรก หรือเมื่อปิดรับสมัคร)
  list-users                                               รายชื่อผู้ใช้ สถานะ จำนวนโน้ต และใช้งานล่าสุด
  suspend <email>                                          ระงับบัญชี (ออกจากระบบทุกอุปกรณ์ทันที)
  unsuspend <email>                                        เปิดบัญชีที่ถูกระงับ
  reset-password <email> [--password-stdin]                ตั้งรหัสผ่านใหม่ให้ผู้ใช้ และออกจากระบบทุกอุปกรณ์
  set-email <old-email> <new-email>                        เปลี่ยนอีเมลของบัญชี (เช่น บัญชีที่ย้ายมาจากเวอร์ชันผู้ใช้คนเดียว)
  delete-user <email> [--yes]                              ลบบัญชีและข้อมูลทั้งหมดของผู้ใช้
  create-invite [--days 7]                                 สร้างรหัสเชิญ (ใช้เมื่อ REGISTRATION_MODE=invite)

ระบบ
  migrate                                                  อัปเดตโครงสร้างฐานข้อมูล
  rollback [steps]                                         ย้อน migration
  backup                                                   สำรองข้อมูลทันที
  backup-status                                            สถานะการสำรองล่าสุดและไฟล์สำรอง
  list-backups                                             แสดงไฟล์สำรอง
  restore <file> [--yes]                                   กู้คืนจากไฟล์สำรอง (ต้องหยุดเซิร์ฟเวอร์ก่อน)
  rebuild-search                                           สร้างดัชนีค้นหาใหม่
  send-mail                                                ส่งอีเมลที่ค้างในคิวทันที
`;

async function readSecret(prompt: string, fromStdin: boolean): Promise<string> {
  if (fromStdin || !process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  process.stdout.write(prompt);
  const stdin = process.stdin;
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          return resolve(value);
        }
        if (c === '\u0003') {
          stdin.setRawMode(false);
          process.stdout.write('\n');
          return reject(new Error('cancelled'));
        }
        if (c === '\u007f' || c === '\b') {
          if (value.length) {
            value = [...value].slice(0, -1).join('');
            process.stdout.write('\b \b');
          }
        } else {
          value += c;
          process.stdout.write('*');
        }
      }
    };
    stdin.on('data', onData);
  });
}

async function askNewPassword(fromStdin: boolean, email: string): Promise<string> {
  const pw = await readSecret(`รหัสผ่านใหม่ (อย่างน้อย ${PASSWORD_MIN} ตัวอักษร): `, fromStdin);
  const problem = passwordProblem(pw, email);
  if (problem) throw new Error(`รหัสผ่านไม่ปลอดภัยพอ (${problem})`);
  if (!fromStdin && process.stdin.isTTY) {
    const again = await readSecret('ยืนยันรหัสผ่าน: ', false);
    if (again !== pw) throw new Error('รหัสผ่านสองครั้งไม่ตรงกัน');
  }
  return pw;
}

async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  const flag = (name: string) => rest.includes(name);
  const option = (name: string) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const config = loadConfig();

  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log(HELP);
    return;
  }

  if (cmd === 'restore') {
    const file = rest.find((a) => !a.startsWith('--'));
    if (!file || !fs.existsSync(file)) throw new Error('ระบุไฟล์สำรองที่มีอยู่จริง: restore <file>');
    if (!flag('--yes')) {
      console.log(`จะกู้คืน ${file}\nทับฐานข้อมูล ${config.dbPath}\n(ฐานข้อมูลเดิมจะถูกเก็บไว้เป็น *.before-restore-*)\nหยุดเซิร์ฟเวอร์ก่อน แล้วรันซ้ำพร้อม --yes เพื่อยืนยัน`);
      return;
    }
    const r = restoreBackup(file, config.dbPath, config.backup.encryptionKey);
    const db = openDb(config.dbPath);
    migrate(db);
    createSearchService(db, new EventBus()).rebuild();
    db.close();
    console.log(`กู้คืนสำเร็จ: ${r.notes} โน้ต${r.previous ? `\nฐานข้อมูลเดิม: ${r.previous}` : ''}`);
    return;
  }

  const db = openDb(config.dbPath);
  try {
    if (cmd === 'migrate') {
      const ran = migrate(db);
      console.log(ran.length ? `applied: ${ran.join(', ')}` : 'up to date');
      return;
    }
    if (cmd === 'rollback') {
      console.log(`rolled back: ${rollback(db, Number(rest[0] ?? 1)).join(', ') || 'nothing'}`);
      return;
    }
    migrate(db);
    const mailer = createMailer(db, createTransport(config.mail.transport, config.mail.from, (m) => console.log(m)));
    const auth = createAuthService(db, mailer, {
      sessionDays: config.sessionDays,
      appUrl: config.appUrl,
      registrationMode: config.registrationMode,
      unverifiedDays: config.unverifiedDays,
    });
    const args = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1] === '--days' || i > 0 && rest[i - 1] === '--locale'));
    const needEmail = (i = 0) => {
      const e = args[i];
      if (!e) throw new Error('ระบุอีเมล');
      return e;
    };
    switch (cmd) {
      case 'create-user': {
        const email = needEmail();
        const locale = option('--locale') === 'en' ? 'en' : 'th';
        await auth.adminCreateUser(email, await askNewPassword(flag('--password-stdin'), email), locale);
        console.log(`สร้างบัญชี ${email} เรียบร้อย (ยืนยันอีเมลแล้ว)`);
        break;
      }
      case 'list-users': {
        const users = auth.listUsers();
        if (!users.length) console.log('ยังไม่มีผู้ใช้');
        for (const u of users) {
          const state = u.status === 'suspended' ? 'ระงับ' : u.email_verified_at ? 'ใช้งาน' : 'ยังไม่ยืนยัน';
          console.log(`${u.email}\t${state}\tโน้ต ${u.notes}\tสมัคร ${String(u.created_at).slice(0, 10)}\tใช้ล่าสุด ${u.last_seen ? String(u.last_seen).slice(0, 10) : '-'}`);
        }
        if (users.some((u) => u.email === PLACEHOLDER_EMAIL)) {
          console.log(`\nบัญชี ${PLACEHOLDER_EMAIL} มาจากเวอร์ชันผู้ใช้คนเดียว ตั้งอีเมลจริงด้วย: set-email ${PLACEHOLDER_EMAIL} <อีเมลของคุณ>`);
        }
        break;
      }
      case 'suspend':
        auth.setStatus(needEmail(), 'suspended');
        console.log('ระงับบัญชีแล้ว และออกจากระบบทุกอุปกรณ์');
        break;
      case 'unsuspend':
        auth.setStatus(needEmail(), 'active');
        console.log('เปิดบัญชีแล้ว');
        break;
      case 'reset-password': {
        const email = needEmail();
        const user = auth.findUser(email);
        await auth.adminResetPassword(email, await askNewPassword(flag('--password-stdin'), String(user.email)));
        console.log('ตั้งรหัสผ่านใหม่แล้ว และออกจากระบบทุกอุปกรณ์');
        break;
      }
      case 'set-email':
        auth.adminSetEmail(needEmail(0), needEmail(1));
        console.log('เปลี่ยนอีเมลแล้ว');
        break;
      case 'delete-user': {
        const email = needEmail();
        const user = auth.findUser(email);
        if (!flag('--yes')) {
          console.log(`จะลบบัญชี ${user.email} และข้อมูลทั้งหมดถาวร รันซ้ำพร้อม --yes เพื่อยืนยัน`);
          break;
        }
        auth.adminDeleteUser(email);
        console.log('ลบบัญชีแล้ว');
        break;
      }
      case 'create-invite': {
        const inv = auth.createInvite(Number(option('--days') ?? 7));
        console.log(`รหัสเชิญ: ${inv.code}\nใช้ได้ครั้งเดียว หมดอายุ ${inv.expires_at}`);
        if (config.registrationMode !== 'invite') console.log(`(ตอนนี้ REGISTRATION_MODE=${config.registrationMode} รหัสเชิญจะใช้ได้เมื่อเป็น invite)`);
        break;
      }
      case 'send-mail':
        console.log(await mailer.flush());
        break;
      case 'backup-status': {
        const run = db.prepare("SELECT * FROM job_runs WHERE name = 'backup'").get() as Record<string, unknown> | undefined;
        console.log(`สำรองล่าสุด: ${run ? `${run.last_run_at} (${run.last_status}) ${run.detail}` : 'ยังไม่เคย'}`);
        console.log(`เข้ารหัส: ${config.backup.encryptionKey ? 'ใช่' : 'ไม่ (ควรตั้ง BACKUP_ENCRYPTION_KEY)'}`);
        console.log(`คัดลอกออกนอกเครื่อง: ${config.backup.command ? 'ตั้งค่าแล้ว' : 'ยังไม่ได้ตั้ง BACKUP_COMMAND'}`);
        for (const f of listBackups(config.backup.dir)) console.log(`  ${f.name}\t${(f.size / 1024).toFixed(0)} KB`);
        break;
      }
      case 'backup':
        console.log(await runBackup(db, config.backup));
        break;
      case 'list-backups':
        for (const f of listBackups(config.backup.dir)) console.log(`${f.name}\t${(f.size / 1024).toFixed(0)} KB`);
        break;
      case 'rebuild-search':
        console.log(`indexed ${createSearchService(db, new EventBus()).rebuild()} notes`);
        break;
      default:
        console.log(HELP);
        process.exitCode = 1;
    }
  } finally {
    db.close();
  }
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err instanceof AppError ? `${err.code} ${JSON.stringify(err.fields)}` : err instanceof Error ? err.message : err);
  process.exit(1);
});
