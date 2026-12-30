# gemini-live-sip

גשר קולי קל משקל (ללא Chromium וללא ffmpeg) בין **ימות המשיח (`type=sip`)** לבין **Gemini Live API** (`BidiGenerateContent` over WebSocket), עם תמיכה בקריאות לכלים (function calling) מול **Cloudflare Worker**.

## משתני סביבה נדרשים
- `GEMINI_API_KEY` — מפתח API מ-Google AI Studio
- `SIP_USERNAME` — שם משתמש SIP מתוך *מרכזיה עסקית* בימות המשיח
- `SIP_PASSWORD` — סיסמת SIP מימות המשיח

## משתנים אופציונליים
- `SIP_SERVER` (ברירת מחדל: `sip.yemot.co.il`)
- `SIP_PORT` (ברירת מחדל: `5060`)
- `GEMINI_LIVE_MODEL` (ברירת מחדל: `gemini-live-1`)
- `GEMINI_VOICE` (ברירת מחדל: `Puck`)
- `CF_WORKER_URL` — כתובת ה-Worker ב-Cloudflare לביצוע פעולות חיצוניות בזמן שיחה
- `CF_WORKER_TOKEN` — טוקן אימות אופציונלי שנשלח כ-`Authorization: Bearer` ל-Worker

## הרצה ובדיקה
```bash
npm install
npm test
npm start
```
בדיקת תקינות זמינה ב-`GET /health`.
