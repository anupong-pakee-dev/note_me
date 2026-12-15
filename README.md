# note_me — ระบบโน้ตส่วนตัวแบบสมาชิก

โน้ต · to-do · ลากจัดลำดับ · จดด่วน · ค้นหาภาษาไทย · ถังขยะ · ส่งออก/นำเข้า/สำรอง · ใช้งานออฟไลน์ได้ทั้งแอป
ผู้ใช้หลายคนสมัครเองได้ (อีเมล + รหัสผ่าน ยืนยันอีเมล) ข้อมูลของแต่ละคนแยกขาดจากกัน

เอกสารออกแบบอยู่ในโฟลเดอร์ [design/](design/) — สร้างตาม [design/notes-app-design.md](design/notes-app-design.md) (เวอร์ชัน 1.0)

- **Server:** Node.js 24.7+ (ใช้ SQLite และ argon2id ที่มีในตัว Node ไม่ต้องคอมไพล์ native module) + Fastify + Nodemailer
- **Client:** React + Vite PWA + IndexedDB (Dexie) + dnd-kit แบบ local-first

## เริ่มใช้งาน (เครื่องตัวเอง)

```powershell
npm install
npm run build
Copy-Item .env.example .env
npm start
```

ในไฟล์ `.env` ตั้ง `APP_URL=http://localhost:3000` (`COOKIE_SECURE=true` ใช้กับ `localhost` ได้)

เปิด http://localhost:3000 แล้วกด **สมัครสมาชิก** ตอนพัฒนา `MAIL_TRANSPORT=log` จะไม่ส่งอีเมลจริง แต่พิมพ์อีเมลพร้อมลิงก์ยืนยันลง log ของเซิร์ฟเวอร์ ให้คัดลอกลิงก์นั้นไปเปิด

ถ้าปิดรับสมัคร (`REGISTRATION_MODE=closed`) ให้สร้างบัญชีจากคำสั่งแทน: `npm run cli -- create-user you@example.com`

ระหว่างพัฒนา ให้รันสองหน้าต่าง: `npm run dev:server` (API ที่พอร์ต `PORT` ใน `.env` ค่าเริ่มต้น 3000) และ `npm run dev:web` (Vite ที่พอร์ต 5174 ส่ง `/api` ต่อไปให้ server ที่พอร์ตเดียวกับ `PORT`) ถ้ารันคู่กับ beginning_me ให้ตั้ง `PORT=3001` เพราะ beginning_me ใช้ 3000 / 5173

## การตั้งค่าหลัก (`.env`)

ดูทุกค่าพร้อมคำอธิบายใน [.env.example](.env.example)

| ตัวแปร | หน้าที่ |
|---|---|
| `APP_URL` | ที่อยู่สาธารณะของแอป ใช้สร้างลิงก์ในอีเมล |
| `REGISTRATION_MODE` | `open` ใครก็สมัครได้ · `invite` ต้องมีรหัสเชิญ · `closed` ปิดรับสมัคร |
| `MAIL_TRANSPORT`, `MAIL_FROM` | `smtp://…` สำหรับส่งอีเมลจริง (`log` = พิมพ์ลง log เท่านั้น) |
| `QUOTA_NOTES`, `QUOTA_MB` | โควตาต่อผู้ใช้ |
| `UNVERIFIED_DAYS` | ลบบัญชีที่ไม่ยืนยันอีเมลภายในกี่วัน (ค่าเริ่มต้น 7) |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` | เปิดการกันบอทสมัครด้วย Cloudflare Turnstile (ไม่บังคับ) |
| `BACKUP_ENCRYPTION_KEY`, `BACKUP_COMMAND` | เข้ารหัสไฟล์สำรอง และคัดลอกออกนอกเครื่อง |

| `SSO_CLIENT_ID`, `SSO_CLIENT_SECRET`, `SSO_CLIENT_NAME`, `SSO_REDIRECT_URIS` | ให้แอปอื่น (beginning_me) เข้าสู่ระบบด้วยบัญชี note_me ดูหัวข้อด้านล่าง |

**ก่อนเปิดให้คนอื่นสมัคร:**
- ตั้ง `MAIL_TRANSPORT` เป็น SMTP จริง ไม่งั้นผู้ใช้ยืนยันอีเมลและรีเซ็ตรหัสไม่ได้
- ตั้ง SPF, DKIM, DMARC ของโดเมนผู้ส่ง ไม่งั้นอีเมลอาจตกไปอยู่ในสแปม
- แก้ข้อความ **ข้อกำหนดและนโยบายความเป็นส่วนตัว** ในส่วน `legal` ของ `web/src/locales/th.json` และ `en.json` ให้ตรงกับผู้ให้บริการจริง (เช่น ช่องทางติดต่อ) ตาม PDPA

## เข้าสู่ระบบครั้งเดียวกับ beginning_me (SSO)

note_me เป็นเจ้าของบัญชี ส่วน [beginning_me](../beginning_me) (งบประมาณ) ขอให้ note_me ยืนยันตัวตนแทน (authorization code + PKCE):

1. beginning_me ส่งเบราว์เซอร์มาที่ `/sso/authorize?...` ของ note_me
2. หน้าเว็บ note_me ให้เข้าสู่ระบบถ้ายังไม่ได้เข้า (สมัคร/ยืนยันอีเมลกลางทางได้ คำขอค้างไว้ 15 นาที) แล้วเรียก `POST /api/v1/sso/authorize` ได้รหัสใช้ครั้งเดียว อายุ 60 วินาที
3. เซิร์ฟเวอร์ beginning_me แลกรหัสที่ `POST /api/v1/sso/token` ด้วยรหัสลับ ได้ข้อมูลบัญชี + session ของตัวเองที่ note_me
4. beginning_me ตรวจ session นั้นเป็นระยะที่ `POST /api/v1/sso/session` และยกเลิกตอนออกจากระบบที่ `POST /api/v1/sso/revoke`

session ของแอปนั้นขึ้นในรายการอุปกรณ์ (หน้าตั้งค่า) ชื่อ `SSO_CLIENT_NAME · เบราว์เซอร์` สั่งออกจากระบบได้เหมือนอุปกรณ์อื่น และถูกยกเลิกเองเมื่อเปลี่ยน/รีเซ็ตรหัส ถูกระงับ หรือลบบัญชี ตั้งค่าตามตัวอย่างใน [.env.example](.env.example) และ README ของ beginning_me

## คำสั่งดูแลระบบ (CLI)

ไม่มีหน้าผู้ดูแลบนเว็บ งานผู้ดูแลทั้งหมดทำผ่านคำสั่งบนเซิร์ฟเวอร์

| คำสั่ง | หน้าที่ |
|---|---|
| `npm run cli -- create-user <email>` | สร้างบัญชีที่ยืนยันอีเมลแล้ว (เช่น บัญชีแรก หรือเมื่อปิดรับสมัคร) |
| `npm run cli -- list-users` | รายชื่อผู้ใช้ สถานะ จำนวนโน้ต ใช้งานล่าสุด |
| `npm run cli -- suspend <email>` / `unsuspend <email>` | ระงับบัญชี (ออกจากระบบทุกอุปกรณ์ทันที) / เปิดคืน |
| `npm run cli -- reset-password <email>` | ตั้งรหัสใหม่ให้ผู้ใช้ และออกจากระบบทุกอุปกรณ์ |
| `npm run cli -- set-email <old> <new>` | เปลี่ยนอีเมลของบัญชี |
| `npm run cli -- delete-user <email> --yes` | ลบบัญชีและข้อมูลทั้งหมด |
| `npm run cli -- create-invite [--days 7]` | สร้างรหัสเชิญใช้ครั้งเดียว (โหมด `invite`) |
| `npm run cli -- send-mail` | ส่งอีเมลที่ค้างในคิวทันที |
| `npm run cli -- backup` / `backup-status` / `list-backups` | สำรองทันที / สถานะการสำรอง / รายการไฟล์ |
| `npm run cli -- restore <file> --yes` | กู้คืน (หยุดเซิร์ฟเวอร์ก่อน) |
| `npm run cli -- migrate` / `rollback [n]` | อัปเดต/ย้อนโครงสร้างฐานข้อมูล |
| `npm run cli -- rebuild-search` | สร้างดัชนีค้นหาใหม่ |

ใส่รหัสผ่านผ่าน pipe ได้ด้วย `--password-stdin`

## อัปเกรดจากเวอร์ชันผู้ใช้คนเดียว

migration `002_multi_user` ทำงานเองตอนเปิดเซิร์ฟเวอร์ ข้อมูลเดิมทั้งหมดจะเป็นของบัญชีแรก ซึ่งได้อีเมลชั่วคราว `owner@note-me.invalid` ให้ตั้งอีเมลจริงทันที:

```powershell
npm run cli -- set-email owner@note-me.invalid you@example.com
```

รหัสผ่านเดิมยังใช้ได้ (ตอนนี้ต้องเข้าสู่ระบบด้วยอีเมล + รหัสผ่าน) การเปลี่ยนแปลงที่ยังไม่ได้ซิงก์ในเครื่องเดิมจะถูกส่งขึ้นในนามบัญชีแรกที่เข้าสู่ระบบบนเครื่องนั้น

## สำรองและกู้คืนข้อมูล (FR-8.4 – 8.6)

- เซิร์ฟเวอร์สำรองเองวันละครั้ง (`BACKUP_HOUR_UTC`) ด้วย `VACUUM INTO` แล้วตรวจ `integrity_check`
- ไฟล์สำรองมีข้อมูลของ **ทุกผู้ใช้** จึงควรตั้ง `BACKUP_ENCRYPTION_KEY` เสมอ **เก็บรหัสนี้ไว้ที่อื่นด้วย** ไม่งั้นกู้คืนไม่ได้
- เก็บรายวัน 14 วัน + รายสัปดาห์ 8 สัปดาห์ ไฟล์ที่เก่ากว่านั้นถูกลบเอง (บัญชีที่ถูกลบจึงหายจากไฟล์สำรองภายใน 8 สัปดาห์)
- **ต้องตั้ง `BACKUP_COMMAND`** เพื่อคัดลอกออกนอกเครื่อง เช่น
  `BACKUP_COMMAND=rclone sync "$BACKUP_DIR" nas:note_me-backups`
  ดูสถานะได้ด้วย `npm run cli -- backup-status`
- ผู้ใช้แต่ละคนกู้ข้อมูลของตัวเองได้ด้วยไฟล์ส่งออก JSON ในหน้า **ตั้งค่า** ส่วนการกู้ทั้งระบบเป็นงานของผู้ดูแล

**ขั้นตอนกู้คืนทั้งระบบ**

1. หยุดเซิร์ฟเวอร์ (`docker compose stop app` หรือปิดโปรเซส)
2. คัดลอกไฟล์สำรองที่ต้องการกลับมาที่เครื่อง
3. `npm run cli -- restore path/to/notes-YYYY-MM-DDTHHMMSSZ.db.enc --yes`
   (ฐานข้อมูลเดิมจะถูกเก็บไว้เป็น `notes.db.before-restore-*`)
4. เปิดเซิร์ฟเวอร์ แล้วบนแต่ละอุปกรณ์กด **ตั้งค่า → ดาวน์โหลดข้อมูลจากเซิร์ฟเวอร์ใหม่ทั้งหมด**

> ก่อนเริ่มใช้จริง ให้ซ้อมกู้คืนบนเครื่องสะอาดอย่างน้อยหนึ่งครั้ง (ชุดทดสอบอัตโนมัติก็ทดสอบขั้นตอนนี้ด้วย)

## Deploy

[docker-compose.yml](docker-compose.yml) มีแอปและ Caddy (HTTPS อัตโนมัติ) แก้โดเมนใน [Caddyfile](Caddyfile) และตั้ง `.env` แล้ว:

```powershell
docker compose up -d --build
docker compose exec app node server/src/cli.ts list-users
```

ระบบต้องเปิดสู่อินเทอร์เน็ตเพื่อให้คนอื่นสมัครได้ จึงควรอยู่หลัง Caddy (HTTPS) และพิจารณาใช้ Cloudflare ช่วยกัน DDoS/บอท ถ้าใช้กันเองในกลุ่มปิด ให้ใช้โหมด `invite`

## การทดสอบ

```powershell
npm test
npm run typecheck
```

ชุดทดสอบครอบคลุมรายการใน 12 ของเอกสารออกแบบ:
- **แยกข้อมูลผู้ใช้ (IDOR):** ผู้ใช้ A อ่าน แก้ ลบ กู้คืน ย้าย ค้นหา ซิงก์ และส่งออกข้อมูลของ B ไม่ได้ทุก endpoint
- **บัญชี:** สมัครทั้งสามโหมด, อีเมลซ้ำตอบเหมือนอีเมลใหม่, ยังไม่ยืนยันเข้าไม่ได้, ลิงก์ใช้ซ้ำหรือหมดอายุไม่ได้, รีเซ็ตรหัสแล้วทุกเครื่องหลุด, ระงับบัญชี, ลบบัญชี, โควตา, rate limit
- **ข้อมูลและซิงก์:** ไม่ล็อกอินเข้าไม่ได้ทุก endpoint, ส่งซ้ำไม่เกิดข้อมูลซ้ำ, ความขัดแย้งเก็บข้อความครบ, ลำดับการลาก, ถังขยะและหมดอายุ 30 วัน, ค้นไทยไม่เว้นวรรค, สลับชนิดโน้ต, ส่งออก/นำเข้า
- **ระบบ:** สำรองแบบเข้ารหัสและกู้บนเครื่องสะอาด, migration ย้อนกลับได้ และอัปเกรดจากเวอร์ชันผู้ใช้คนเดียว

## โครงสร้าง

```
design/            เอกสารออกแบบ
shared/            ชนิดข้อมูล กติกาซิงก์ fractional index และการแปลงโน้ต↔to-do (ใช้ทั้งสองฝั่ง)
server/src/
  core/            event bus, job scheduler, error format, mailer (คิวอีเมล)
  db/              SQLite + migrations (ย้อนกลับได้)
  modules/auth     สมัคร ยืนยันอีเมล เข้าสู่ระบบ ลืมรหัส session rate limit งานผู้ดูแล
  modules/notes    โน้ต to-do ถังขยะ จดด่วน และตัวรับ mutation ของการซิงก์ (ทุก query ผ่าน forUser(userId))
  modules/sync     /sync/push, /sync/pull
  modules/search   ดัชนี FTS5 trigram (อัปเดตผ่าน event กรองตามผู้ใช้)
  modules/data     ส่งออก/นำเข้า (ต่อผู้ใช้) และสำรองข้อมูล (ทั้งระบบ)
  cli.ts           คำสั่งดูแลระบบ
web/src/
  lib/db.ts        IndexedDB แยกหนึ่งชุดต่อบัญชี (ข้อมูลในเครื่อง + outbox)
  lib/repo.ts      ทุกการเขียน: เขียนในเครื่องทันที แล้วเข้าคิว
  lib/sync.ts      push/pull อัตโนมัติ และตัวบอกสถานะ
  lib/search.ts    ค้นหาออฟไลน์
  components/      หน้าจอทั้งหมด (AuthPages = สมัคร/เข้าสู่ระบบ/ยืนยัน/ลืมรหัส/นโยบาย)
```

ข้อความหน้าจอและนโยบายความเป็นส่วนตัวอยู่ใน `web/src/locales/th.json` และ `en.json` (เพิ่มภาษา = เพิ่มไฟล์) ส่วนข้อความอีเมลอยู่ใน `server/src/core/mailer.ts`
