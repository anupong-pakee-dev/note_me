# note_me — ระบบโน้ตส่วนตัวแบบสมาชิก

โน้ต · to-do · ลากจัดลำดับ · จดด่วน · ค้นหาภาษาไทย · ถังขยะ · ส่งออก/นำเข้า/สำรอง · ใช้งานออฟไลน์ได้ทั้งแอป
ผู้ใช้หลายคนสมัครเองได้ (อีเมล + รหัสผ่าน ยืนยันอีเมล) ข้อมูลของแต่ละคนแยกขาดจากกัน

เอกสารออกแบบอยู่ในโฟลเดอร์ [design/](design/) — สร้างตาม [design/notes-app-design.md](design/notes-app-design.md) (เวอร์ชัน 1.0)

- **Server:** Node.js 24.7+ (argon2id ในตัว Node) + Fastify + Nodemailer
- **ฐานข้อมูล:** PostgreSQL (เช่น Neon) ผ่าน `DATABASE_URL` · ถ้าไม่ตั้ง จะใช้ PostgreSQL แบบฝังในตัว (PGlite) เก็บที่ `data/pg` ไม่ต้องติดตั้งอะไรเพิ่ม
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
| `DATABASE_URL` | PostgreSQL ที่ใช้จริง (เว้นว่าง = ฐานข้อมูลฝังในตัวที่ `PGLITE_DIR`) |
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
- แก้ข้อความ **ข้อกำหนดและนโยบายความเป็นส่วนตัว** ในส่วน `legal` ของ `web/src/locales/th.json`, `en.json` และ `ja.json` ให้ตรงกับผู้ให้บริการจริง (เช่น ช่องทางติดต่อ) ตาม PDPA

## เข้าสู่ระบบครั้งเดียวกับ beginning_me (SSO)

note_me เป็นเจ้าของบัญชี ส่วน [beginning_me](../beginning_me) (งบประมาณ) ขอให้ note_me ยืนยันตัวตนแทน (authorization code + PKCE):

1. beginning_me ส่งเบราว์เซอร์มาที่ `/sso/authorize?...` ของ note_me
2. หน้าเว็บ note_me ให้เข้าสู่ระบบถ้ายังไม่ได้เข้า (สมัคร/ยืนยันอีเมลกลางทางได้ คำขอค้างไว้ 15 นาที) แล้วเรียก `POST /api/v1/sso/authorize` ได้รหัสใช้ครั้งเดียว อายุ 60 วินาที
3. เซิร์ฟเวอร์ beginning_me แลกรหัสที่ `POST /api/v1/sso/token` ด้วยรหัสลับ ได้ข้อมูลบัญชี + session ของตัวเองที่ note_me
4. beginning_me ตรวจ session นั้นเป็นระยะที่ `POST /api/v1/sso/session` และยกเลิกตอนออกจากระบบที่ `POST /api/v1/sso/revoke`

หรือเข้าสู่ระบบในหน้าของ beginning_me เองโดยไม่ต้องย้ายมาที่ note_me: เซิร์ฟเวอร์ beginning_me ส่งอีเมล + รหัสผ่านที่กรอกมาตรวจที่ `POST /api/v1/sso/login` (ต้องมีรหัสลับ จำกัดการเดารหัสร่วมกับหน้าเข้าสู่ระบบของ note_me) ได้ผลเหมือนข้อ 3

กด **โน้ต** ใน beginning_me แล้วเข้า note_me ด้วยบัญชีเดียวกันโดยไม่ต้องพิมพ์รหัส: หน้า `/sso/enter` สร้าง PKCE + state แล้วไปที่ beginning_me ซึ่งขอรหัสใช้ครั้งเดียวจาก `POST /api/v1/sso/handoff` (ต้องมีรหัสลับและ session ที่ยังใช้ได้) แล้วกลับมาแลกเป็น session ที่ `POST /api/v1/sso/enter` เปิด note_me ตรง ๆ ยังต้องเข้าสู่ระบบเอง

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
| `npm run cli -- import-sqlite <file>` | ย้ายบัญชีและโน้ตจากฐานข้อมูล SQLite เดิม เข้าฐานข้อมูลที่ยังว่าง |

ใส่รหัสผ่านผ่าน pipe ได้ด้วย `--password-stdin`

- ฐานข้อมูลฝังในตัวเปิดได้ทีละโปรเซส ให้หยุดเซิร์ฟเวอร์ก่อนรันคำสั่ง (ถ้าใช้ `DATABASE_URL` ไม่ต้องหยุด)
- สั่งงานฐานข้อมูลบน cloud: ใส่ `DATABASE_URL=…` ในไฟล์ `.env.production.local` (ไม่ถูก commit) แล้วใช้ `npm run cli:prod -- <คำสั่ง>`

## ย้ายข้อมูลจากฐานข้อมูล SQLite เดิม

ก่อนเวอร์ชันนี้ข้อมูลอยู่ใน `data/notes.db` ไฟล์เดิมถูกอ่านอย่างเดียว ไม่ถูกแก้หรือลบ:

```powershell
npm run cli -- import-sqlite data/notes.db
```

ฐานข้อมูลปลายทางต้องยังไม่มีบัญชี (ถ้ามีแล้วคำสั่งจะหยุดโดยไม่แก้อะไร) รหัสผ่านเดิมใช้ได้ แต่ต้องเข้าสู่ระบบใหม่ทุกอุปกรณ์ ใช้กับไฟล์สำรองเดิม (`.db`, `.db.enc`) ได้ด้วย

## สำรองและกู้คืนข้อมูล (FR-8.4 – 8.6)

- เซิร์ฟเวอร์สำรองเองวันละครั้ง (`BACKUP_HOUR_UTC`) เป็นไฟล์ `notes-*.json.gz` ที่มีทุกตาราง ณ เวลาเดียวกัน กู้ลง PostgreSQL ตัวไหนก็ได้
- ไฟล์สำรองมีข้อมูลของ **ทุกผู้ใช้** จึงควรตั้ง `BACKUP_ENCRYPTION_KEY` เสมอ **เก็บรหัสนี้ไว้ที่อื่นด้วย** ไม่งั้นกู้คืนไม่ได้
- เก็บรายวัน 14 วัน + รายสัปดาห์ 8 สัปดาห์ ไฟล์ที่เก่ากว่านั้นถูกลบเอง (บัญชีที่ถูกลบจึงหายจากไฟล์สำรองภายใน 8 สัปดาห์)
- **ต้องตั้ง `BACKUP_COMMAND`** เพื่อคัดลอกออกนอกเครื่อง เช่น
  `BACKUP_COMMAND=rclone sync "$BACKUP_DIR" nas:note_me-backups`
  ดูสถานะได้ด้วย `npm run cli -- backup-status`
- ผู้ใช้แต่ละคนกู้ข้อมูลของตัวเองได้ด้วยไฟล์ส่งออก JSON ในหน้า **ตั้งค่า** ส่วนการกู้ทั้งระบบเป็นงานของผู้ดูแล

- **บน Vercel ไม่มีการสำรองอัตโนมัติ** เพราะไม่มีดิสก์ ให้รัน `npm run cli:prod -- backup` จากเครื่องตัวเองเป็นระยะ นอกเหนือจากการย้อนเวลาของ Neon

**ขั้นตอนกู้คืนทั้งระบบ**

1. หยุดเซิร์ฟเวอร์ (`docker compose stop app` หรือปิดโปรเซส)
2. คัดลอกไฟล์สำรองที่ต้องการกลับมาที่เครื่อง
3. `npm run cli -- restore path/to/notes-YYYY-MM-DDTHHMMSSZ.json.gz.enc --yes`
   (ข้อมูลเดิมจะถูกสำรองไว้เป็น `before-restore-*` ในโฟลเดอร์สำรองก่อน)
4. เปิดเซิร์ฟเวอร์ แล้วบนแต่ละอุปกรณ์กด **ตั้งค่า → ดาวน์โหลดข้อมูลจากเซิร์ฟเวอร์ใหม่ทั้งหมด**

> ก่อนเริ่มใช้จริง ให้ซ้อมกู้คืนบนเครื่องสะอาดอย่างน้อยหนึ่งครั้ง (ชุดทดสอบอัตโนมัติก็ทดสอบขั้นตอนนี้ด้วย)

## Deploy ฟรี (Vercel + Neon)

[vercel.json](vercel.json) ตั้งค่า build, region (Singapore), เส้นทาง และงานรายวันไว้แล้ว: Vercel เสิร์ฟหน้าเว็บจาก `web/dist` ส่วน `/api/*` เข้า [api/index.mjs](api/index.mjs) → [server/src/vercel.ts](server/src/vercel.ts)

1. สร้างโปรเจกต์ที่ [Neon](https://neon.com) (region Singapore) แล้วคัดลอก connection string แบบ pooled (แยกจากของ beginning_me)
2. `npx vercel login` แล้ว `npx vercel link` ในโฟลเดอร์นี้ (Root Directory ปล่อยเป็นโฟลเดอร์หลัก)
3. ที่หน้าโปรเจกต์ใน Vercel → **Settings → Environment Variables** เพิ่มเฉพาะ **Production**: `DATABASE_URL` และ `CRON_SECRET` (ข้อความสุ่มยาว ๆ)
4. `npx vercel deploy --prod` (migration รันตอน build ของ production)
5. สร้างบัญชีแรก หรือย้ายข้อมูลเดิม (อย่างใดอย่างหนึ่ง) ด้วย `npm run cli:prod` ตามหัวข้อคำสั่งดูแลระบบ:
   `npm run cli:prod -- import-sqlite data/notes.db` หรือ `npm run cli:prod -- create-user you@example.com`

- **การสมัครปิดอยู่จนกว่าจะตั้งอีเมล:** บน Vercel ถ้าไม่ได้ตั้ง `MAIL_TRANSPORT` เป็น `smtp://…` ค่าเริ่มต้นของ `REGISTRATION_MODE` คือ `closed` เพราะผู้สมัครจะยืนยันอีเมลไม่ได้
- `APP_URL` ไม่ต้องตั้ง ยกเว้นใช้โดเมนของตัวเอง
- ไม่มีโปรเซสที่รันค้าง: อีเมลส่งทันทีหลังคำขอ งานล้างข้อมูลทำหลังคำขอ (ไม่เกินทุก 5 นาที) และวันละครั้งผ่าน `/api/v1/cron`
- Vercel จำกัดคำขอละ 4.5 MB ไฟล์นำเข้า JSON ที่ใหญ่กว่านั้นให้นำเข้าที่เซิร์ฟเวอร์ในเครื่องที่ตั้ง `DATABASE_URL` ชี้ไป Neon
- เปลี่ยน CSP ใน `server/src/app.ts` แล้วต้องแก้ใน `vercel.json` ด้วย

## Deploy ด้วย Docker

[docker-compose.yml](docker-compose.yml) มีแอป, PostgreSQL และ Caddy (HTTPS อัตโนมัติ) แก้โดเมนใน [Caddyfile](Caddyfile) และตั้ง `.env` (รวม `POSTGRES_PASSWORD` ใช้เฉพาะตัวอักษรและตัวเลข) แล้ว:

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
- **ระบบ:** สำรองแบบเข้ารหัสและกู้บนเครื่องสะอาด, migration ย้อนกลับได้, ย้ายจาก SQLite, transaction และคำขอที่มาพร้อมกัน

ปกติทดสอบบน PGlite ถ้าตั้ง `TEST_DATABASE_URL` จะรันชุดเดียวกันบน PostgreSQL จริง (สร้างฐานข้อมูลชั่วคราว `note_me_test_*` แล้วลบทิ้ง)

## โครงสร้าง

```
design/            เอกสารออกแบบ
shared/            ชนิดข้อมูล กติกาซิงก์ fractional index และการแปลงโน้ต↔to-do (ใช้ทั้งสองฝั่ง)
server/src/
  core/            event bus, job scheduler, error format, mailer (คิวอีเมล)
  db/              PostgreSQL (pg / PGlite) + migrations (ย้อนกลับได้)
  modules/auth     สมัคร ยืนยันอีเมล เข้าสู่ระบบ ลืมรหัส session rate limit งานผู้ดูแล
  modules/notes    โน้ต to-do ถังขยะ จดด่วน และตัวรับ mutation ของการซิงก์ (ทุก query ผ่าน forUser(userId))
  modules/sync     /sync/push, /sync/pull
  modules/search   ค้นหาแบบบางส่วนของข้อความ (กรองตามผู้ใช้)
  modules/data     ส่งออก/นำเข้า (ต่อผู้ใช้) และสำรองข้อมูล (ทั้งระบบ)
  modules/cron     จุดเรียกงานรายวันของ Vercel Cron
  server.ts        เซิร์ฟเวอร์ปกติ · vercel.ts = ทางเข้าบน Vercel
  cli.ts           คำสั่งดูแลระบบ
web/src/
  lib/db.ts        IndexedDB แยกหนึ่งชุดต่อบัญชี (ข้อมูลในเครื่อง + outbox)
  lib/repo.ts      ทุกการเขียน: เขียนในเครื่องทันที แล้วเข้าคิว
  lib/sync.ts      push/pull อัตโนมัติ และตัวบอกสถานะ
  lib/search.ts    ค้นหาออฟไลน์
  components/      หน้าจอทั้งหมด (AuthPages = สมัคร/เข้าสู่ระบบ/ยืนยัน/ลืมรหัส/นโยบาย)
```

ข้อความหน้าจอและนโยบายความเป็นส่วนตัวอยู่ใน `web/src/locales/th.json`, `en.json` และ `ja.json` ส่วนข้อความ error และอีเมลอยู่ใน `server/src/core/errors.ts` และ `mailer.ts` (เพิ่มภาษา = เพิ่มข้อความทั้งสามที่, เพิ่มใน `server/src/core/locale.ts`, `web/src/lib/prefs.ts`, `web/src/lib/i18n.ts` และทำ migration ของ `users.locale`)
