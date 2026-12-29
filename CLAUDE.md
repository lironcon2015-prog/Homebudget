# חיסכון בטוקנים — פעיל בכל סשן

בכל סשן עובדים לפי הסקיל `token-efficient-workflow`
(`.claude/skills/token-efficient-workflow/SKILL.md`), שקוראים בתחילת הסשן. הכללים המלאים נמצאים
שם: חיפוש ממוקד לפני קריאה, קריאת טווחים, עריכה נקודתית, ובלי מילות מילוי. הסקיל
נשאר פעיל אלא אם המשתמש ביקש במפורש לחרוג ממנו במשימה מסוימת. מה שכתוב כאן גובר עליו.

---

# משוב משתמש — בדיקה בתחילת כל סשן (חובה)

המשתמש מתעד באגים/רעיונות דרך כפתורי "באג"/"רעיון" שבראש כל מסך (`feedback.js`),
והם נפתחים אוטומטית כ-issues ברפו עם התווית `user-feedback`.

**בתחילת כל סשן**, לפני שמתחילים במשימה אחרת:
1. קראו את ה-issues הפתוחים עם התווית `user-feedback` (כלי `mcp__github__list_issues`
   על `lironcon2015-prog/homebudget`, `state=open`, `labels=user-feedback`).
2. אם אין — המשיכו רגיל, בלי להזכיר.
3. אם יש — סכמו אותם בקצרה (כותרת + סוג bug/enhancement) **ושאלו את המשתמש
   באמצעות `AskUserQuestion` האם לטפל בהם עכשיו**, ובאיזה סדר עדיפות. אל תתחילו
   לטפל בלי אישור.
4. כשמטפלים ב-issue ופותרים אותו — סִגרו אותו (`mcp__github__issue_write`/עדכון
   סטטוס) והזכירו זאת בסיכום.

זו הנחיה קבועה לפרויקט — לבצע גם אם הנחיות הסשן לא מזכירות זאת.

---

# הנחיות לפרויקט finance-app

## Git workflow

- **ברירת המחדל: דחיפה ל-`main`.** לאחר סיום עבודה על branch פיצ'ר, מזגו אותו ל-`main` (fast-forward מועדף) ודחפו את `main` ל-origin. אין צורך לפתוח PR אלא אם התבקש במפורש.
- אם הוגדר branch פיצ'ר ייעודי למשימה, פתחו עליו את הקומיטים — אבל **הדחיפה הסופית חייבת להגיע ל-`main`**.
- **הוראת קבע של בעל הריפו: בסיום המשימה ממזגים ל-`main` ודוחפים, בלי לשאול לאישור.** גם כשהסשן הוגדר לעבוד על ענף אחר — דוחפים אותו, ואחר כך ממזגים ל-`main` ודוחפים את `main`.
- קומיטים אטומיים לפי שלב לוגי; הודעות קומיט באנגלית.
- לעולם לא `--no-verify`, `--force` ל-`main`, או שינוי של קומיטים שכבר נדחפו.

## App version / release flow

בכל שינוי משמעותי בקוד ה-UI/לוגיקה:

1. בומפ `APP_VERSION` ב-`app.js:1`.
2. עדכון `version.json` (`version` + `cache`).
3. עדכון `CACHE_VERSION` ב-`sw.js:1`.
4. עדכון `_v` ו-`?v=` בכל תגי ה-`<script>`/`<link>` ב-`index.html`.
5. אם נוסף קובץ JS חדש — להוסיף גם למערך `ASSETS` ב-`sw.js`.

לוגיקת העדכון: ה-SW ב-`sw.js` מחזיר network-first ל-HTML ול-`version.json`. רישום ה-SW ב-`index.html` מאזין ל-`updatefound` ומציג `#updateToast`. כפתור "בדוק עדכון" בהגדרות קורא ל-`checkForUpdate()` שמשווה ל-`APP_VERSION`, מנקה את המטמון ומרענן.

**לא מערבבים גרסאות** (מאז 1.55.0): ה-SW ממלא מטמון חדש עם `cache: 'reload'` (GitHub Pages מרשה לדפדפן להחזיק קובץ 10 דקות), וקובץ שהדף ביקש ב-`?v=` אחר משלו מגיע מהרשת ולא מהמטמון הישן. מלכודת: בקשת רשת מהדף ברגע ש-SW חדש מותקן משאירה את הישן עסוק, ו-Chrome לא משלים את ההחלפה — הדף הבא נתקע. לכן `_showUpdateToast` קוראת את הגרסה המותקנת משמות ה-caches.

**ספריות חיצוניות נשמרות ב-`vendor/`** (גרפים, אקסל, גופן), עם מספר גרסה בשם הקובץ — `vendor/README.md`. אין לטעון ספרייה מ-CDN. ספריות האקסל נטענות רק כשצריך (`loadXlsx`/`loadXlsxStyle` ב-`ui.js`), וכל גרף מצויר דרך `drawChart`, כדי שגרף שנכשל לא יעצור את המסך.

**הרשימה הזו חלה על אפליקציית הכספים בלבד.** ל-`invest/` יש מחזור גרסאות משלה שה-CI מנהל — ראו למטה.

## קבצים שה-CI הוא הבעלים שלהם (אין לגעת)

`invest/dist/KidsPortfolio-Offline.html` ו-`invest/version.json` נכתבים ע"י
`invest-offline.yml` אחרי כל דחיפה ל-`main`. **אין לבמפ את הגרסה ואין לבצע commit
ל-bundle מענף.** מותר ורצוי לבנות מקומית (`node tools/build-offline.js` מתוך
`invest/`) כדי לוודא שהבנייה עוברת — אבל לזרוק את התוצר לפני ה-commit:

```
git checkout origin/main -- invest/dist invest/version.json
```

הסיבה היא לא סדר וניקיון. ה-bundle מקודד את כל עץ המקור, ולכן בנייה שלו מבסיס
ישן **מוחקת בשקט את העבודה של אחרים בתוך קובץ אחד** — ושום review של diff לא
יתפוס את זה. כשזה לא נאכף, זה כבר ייצר conflict על קובץ שאיש לא עורך ידנית,
במפי גרסה כפולים לאותה מהדורה, ו-PR שכמעט החזיר לאחור מיזוג קודם.

`generated-files.yml` מפיל PR שנוגע בהם. לבמפ minor/major מכוון — תווית
`allow-generated`.

## לפני פתיחת ענף

`git fetch origin main` **לפני** יצירת הענף, לא אחרי. ה-CI דוחף ל-`main` תוך
פחות מדקה מכל מיזוג, כך ש-`origin/main` המקומי מתיישן כמעט מיד.

## אפליקציית המשנה `invest/` — תיק ההשקעות של הילדים

תת-אפליקציה עצמאית (ES modules, שפת עיצוב משלה) שמוגשת מ-`/invest/` ומשתפת עם
האפליקציה הזו **origin, ולכן גם `localStorage`**. זו הסיבה שהיא הועברה לכאן:
בלי origin משותף העותק בדסקטופ והעותק בנייד לא יכולים לראות אותם נתונים.
הכללים המלאים שלה ב-`invest/CLAUDE.md`. מה שחשוב מהצד הזה:

- **בדסקטופ** היא מוטמעת ב-iframe same-origin (`invest.js`, מסך `invest`).
  **בנייד** היא PWA מותקנת נפרדת — פריט הניווט מוסתר ו-`navigate()` מחזיר
  `#invest` ללוח הבקרה. אל תוסיפו לה renderer מובייל כאן; ההפרדה מכוונת.
- **המפתחות שלה (`juniorinvest:*`) *לא* נכללים בגיבוי שלנו.** היא מסנכרנת את
  עצמה לקובץ Drive נפרד (`kids-portfolio.json`), ואנחנו ל-`finance-app-backup.json`.
  זו הפרדה מכוונת: שתי אפליקציות שדוחפות מסמך אחד היו דורסות זו את זו בכל
  עריכה. אל תוסיפו אותם ל-`collectBackupData` ואל תרחיבו את `_isBackupKey` —
  זה נוסה, וזו הסיבה שזה הוסר.
- **`/invest/` מוחרג מה-Service Worker** (`sw.js`). היא בתוך ה-scope שלנו אבל
  מנקה cache דרך importmap מגורסן משלה.
- **מחזור גרסאות נפרד.** ל-`invest/` יש `version.json` משלה, שה-workflow
  `invest-offline.yml` מבמפ אוטומטית. `APP_VERSION` וה-`?v=` כאן לא נוגעים בה
  ולהפך — אל "תתקנו" את זה לכדי מספר גרסה אחד.

## Architecture notes

- Vanilla JS, scripts קלאסיים (לא modules). משתנים ברמת הקובץ חשופים גלובלית — שימו לב להתנגשויות שמות.
- אחסון: `localStorage` בלבד דרך `DB.get/set` ב-`app.js`.
- `core.js` הוא source-of-truth לחישובי הכנסות/הוצאות/יתרות. אל תספרו `amount` ישירות ב-UI — השתמשו ב-`isCountedIncome`/`isCountedExpense`/`countedExpenseAmount`/`sumIncome`/`sumExpenses`, ול-`mineAmount` לסכום של עסקה אחת: רק החלק של המשתמש נספר.
- Transfers משפיעים על יתרת שני הצדדים (ראו `getAccountBalance`), אבל לא נספרים כהכנסה/הוצאה ב-P&L.
- Refund עם `amount > 0` מקטין הוצאות, לא נספר כהכנסה.
- UI בעברית RTL, מטבע ILS, Chart.js לגרפים, Gemini ל-parsing של דוחות.
- Gemini: `callGemini(key, body, { task })` ב-`app.js`, ברירת המחדל `gemini-helium` → `gemini-3.8-flash` →
  `gemini-3.5-flash-lite` (ניתן לעריכה בהגדרות). ראו "מפל המודלים" למטה.

## Design principles (not obvious from code)

### P&L scope = checking + cash בלבד
`PL_ACCOUNT_TYPES` מוגדר רק ל-`checking`+`cash` בכוונה. CC/חיסכון/השקעות מכילים "פירוט" של תנועות שגם מופיעות כחיוב מרוכז בעו"ש — ספירה של שניהם = double counting. בנוסף, יתרות CC/חיסכון לא אמינות בלי נתונים בזמן אמת, ולכן הן לא מוצגות בדשבורד / הגדרות.

### קטגוריות במסכי בחירה — `getCategoriesSorted()`
כל UI שמבקש מהמשתמש **לבחור** קטגוריה (select/picker/grid) חייב לקרוא
`getCategoriesSorted()` — מיון אלפביתי לפי שם עם collation עברי. רשימה
שסורקים בעיניים לפי שם חייבת להיות ממוינת לפי שם; סדר האחסון הוא רק "לפי סדר
ההוספה". `getCategories()` נשאר source-of-truth לזהות ולמסלולי ה-CRUD בהגדרות
שכותבים בחזרה לפי אינדקס — אל תחליפו אותו שם.

### Vendor aliases (resolveVendor)
כל הצגה של vendor חייבת לעבור דרך `resolveVendor()`. ה-aliases מאחסנים רשימת patterns → displayName ומתאימים substring longest-first. מתפרסמים גם ב-grouping (recurring, top vendors) כדי שעסקאות אותו "ספק לוגי" יאוחדו גם אם שמם הגולמי שונה.

### מפל המודלים — ניסיון חוזר, דילוג, והרחקה זמנית
מודל חדש עונה 503 `"currently experiencing high demand"` בשבועות הראשונים
שלו, לסירוגין. זו מגבלת קיבולת משותפת — היא לא תלויה במפתח, בתשלום או ב-tier,
והיא באה והולכת בין דקה לדקה. לכן `callGemini` ב-`app.js` היא לא "ניסיון אחד
לכל מודל":

- **עד `GEMINI_MAX_ATTEMPTS`=3 ניסיונות לאותו מודל** עם backoff מעריכי
  (`GEMINI_RETRY_BASE_MS`=700ms ‏× 2^n + jitter). ניסיון בודד הפך תקלה של
  שתי שניות להורדה קבועה למודל החלש ברשימה — או לכישלון מוחלט כשהגל רחב.
- **סיווג השגיאה קובע את המהלך.** חולף (429/500/502/503/504, כשל רשת,
  `RESOURCE_EXHAUSTED`/`UNAVAILABLE`/`INTERNAL`/`DEADLINE_EXCEEDED`) → ניסיון
  חוזר ואז המודל הבא. **שם מודל לא קיים (404/`NOT_FOUND`) → דילוג מיידי**, בלי
  ניסיונות: הוא לעולם לא יענה, אבל הבא בתור כן. מפתח פסול / בקשה שגויה →
  זריקה מיידית, כי כל מודל ברשימה יענה אותו דבר.
- **`fetch` שנזרק נתפס.** קודם הוא ברח מהלולאה והרג את המפל לפני שהמודל הבא
  נוסה בכלל — נפילת רשת רגעית נראתה כשגיאה קשה.
- **`_geminiCooldown`** מרחיק מודל שמיצה את הניסיונות ל-`GEMINI_COOLDOWN_MS`=5
  דקות, כדי שהבקשה הבאה לא תשלם שוב את אותם שלושה ניסיונות. בזיכרון בלבד
  (הקיבולת חוזרת מעצמה, ורענון מחזיר למודל המועדף הזדמנות), הרחקה **דוחפת
  לסוף התור ולא מוחקת** — מפל לא יכול להתרוקן — וקריאה מוצלחת (או בדיקה ידנית
  מוצלחת ב-`testGeminiModels`) מנקה אותה.
- **`task` קובע מי נשאל ראשון, כמה הוא חושב וכמה מחכים** (`GEMINI_TASKS`, מאז 1.58.0): `small` (זיהוי, סיווג) מתחיל ב-Flash-Lite,
  `chat` ו-`text` בראש הרשימה, ו-`statement` במודל שנבחר בהגדרות (`getStatementModel`, ברירת מחדל 3.8, עד שהמשתמש ישווה דוח
  אמיתי). מודל שלא ברשימה של המשתמש לא נשאל. מודל שלא ענה עד סוף הזמן לא נשאל שוב.
- **בגוף הבקשה:** בלי `temperature` (המודלים החדשים מתעלמים או דוחים), בלי `maxOutputTokens` נמוך (החשיבה נספרת בו), תשובה קצרה
  ב-`responseSchema`, ובקשה לא נגמרת בתור של `model`. Helium קורא PDF כתמונה אלא אם מבקשים גם טקסט (`_geminiBody`).
- **המשתמש רואה מה קרה:** טוסט בכל נפילה למודל הבא, והשגיאה הסופית מונה כל
  מודל וסיבתו במקום "כל המודלים עמוסים". טסטים: `tests/gemini.test.mjs`.

### Cache invalidation
יש caches עם TTL 500ms ב-`core.js` (חשבונות P&L, קטגוריות חיסכון והון, aliases, ועוד). אחרי כתיבה של חשבונות/קטגוריות/כללים/aliases חובה לקרוא ל-`invalidateAllCaches()`, אחרת הטבלאות ב-UI מסתכנות בסטייל במשך חצי שנייה.

### V2 design language (מאז 1.37.0)
"מאט כהה · אקסנט אחד · מספרים קודם". הטוקנים מוגדרים בראש `style.css`, לשני המראים: משטחים אטומים
(`--bg-surface`, `--bg-elevated`, בלי blur ובלי הילות על כרטיסים), הגרדיאנט שמור ל-CTA הראשי ול-active
בלבד, רדיוסים 14/22/24. ה-sidebar הוא rail אייקונים 96px בדסקטופ (`--sidebar-w`) שחוזר להיות drawer שורות
ב-≤900px. `--bg-elev` הוא alias ל-`--bg-elevated`. `body` עם `tabular-nums` גלובלי. מודאלים: פאנל אטום +
overlay מטושטש. **צבע חדש הוא טוקן לשני המראים, וטקסט עומד ב-4.5:1** — הכללים ב-`docs/dev/ui.md`.
מסמכי העיצוב: `mockups/premium-v2-desktop.html` (כולל טאב "שפה") ו-`premium-v2-mobile.html`.

### אין אימוג׳ים במערכת (מאז 1.44.0)
**כלל מוחלט: לא מוסיפים אימוג׳י לשום פלט שהמשתמש רואה** — כפתורים, כותרות,
טוסטים, badges, empty states, כותרות מודאל, הודעות שגיאה, ופרומפטים ל-Gemini
(הפרומפט מבקש מילות מפתח בטקסט, כי מה שהמודל מחזיר מוצג כמו שהוא).

- **קישוט → מוחקים.** רוב האימוג׳ים היו קידומת לטקסט שכבר אומר הכל
  (`📥 ייבוא מאקסל` → `ייבוא מאקסל`). אין מה לשים במקום.
- **משמעות → `uiIcon(id, size, color, label)`** ב-`icons.js`. אותו רג׳יסטרי
  (`CAT_ICON_META`) משרת גם אייקוני קטגוריה וגם גליפי UI, ולכן `ic:<id>` נפתר
  זהה בשני המקומות; גליפי ה-UI פשוט לא נכללים ב-`CAT_ICON_GROUPS` כדי שה-picker
  יישאר רשימת **קטגוריות**. פלט: `<span class="ui-ic">` עם SVG מונוכרום 24×24
  שיורש `color`.
- **חומרה = צבע, לא פיקטוגרמה** — `.sev-dot` + `.sev-high/med/low`.
- **טיפוגרפיה נשארת:** `✕ › ‹ → ← ↗ ▲ ▼ ▾ ✓ ⇄ ⌘ ↻ ↺ ≠ − ═ ─`. אלה תווי טקסט מונוכרומיים
  שיורשים גופן וצבע, לא אימוג׳י.
- **אייקונוגרפיה מותאמת לקהל שומר מסורת.** אין חזיר (חיסכון = `vault`, כספת)
  ואין צלב (רפואה = `stethoscope`). גם `pizza` נוקתה מנקודות שנקראות כפפרוני.
  לפני שמוסיפים גליף חדש מספריית צד-שלישי — לרנדר ולהסתכל, לא להסיק מה-path.
- **מזהה גליף לא נעלם — הוא עובר ל-`CAT_ICON_ALIAS`.** `cat.icon` הוא נתון
  ב-localStorage של המשתמש, ולכן שינוי שם חייב alias (רינדור מיידי) +
  `migrateRenamedCatIcons_v1` (כתיבה חוזרת כדי שה-picker יסמן נכון). הדגל של
  המיגרציה שומר את **חתימת טבלת ה-alias** ולא `'1'`, כדי שגליף שישונה בעתיד
  לא ידלג על מי שכבר רץ פעם אחת.
- **`_EMOJI_CAT_ICON` ב-`icons.js` הוא היוצא היחיד.** אלה **מפתחות מיגרציה**
  לנתוני משתמשים ותיקים, לא טקסט שמוצג. אסור למחוק.
- קטגוריות מובנות (`app.js`) וקטגוריות מסמכים (`PROP_DOC_BUILTIN_CATS`) מאחסנות
  `'ic:<id>'`. קטגוריה מותאמת אישית ישנה שנושאת אימוג׳י נופלת ל-`ic:folder`
  דרך `_pdCatIcon` — בלי מיגרציה כותבת.

**מלכודת:** `uiIcon()` מחזיר HTML. הקשרים שמרונדרים דרך `textContent` (כותרת
`UK_sheet`, `<option>`, `msg.textContent`) חייבים גרסת טקסט בלבד — ראו
`_propTypeLabel` מול `_propTypeText` ו-`catIconText` מול `catIconHTML`.

הערה: `mockups/*.html` הם קבצי עיצוב היסטוריים שלא נטענים באפליקציה ועדיין
מכילים אימוג׳ים. הם **לא** מקור סמכות לאייקונוגרפיה — `icons.js` הוא.

### Convention: modal class = `.open`
כל ה-modals פועלים לפי `.open` (לא `.show`). כך גם `#sidebar`/`#sidebarOverlay`.

### Idx→key map עבור onclick עם עברית
משתנים שמכילים עברית/סימני פיסוק (`vendor`, `recurring.key`) לא שורדים inline `onclick="..."` — ה-escape נשבר. הדפוס: הרשימה שצוירה נשמרת במשתנה (`_recList`, `_topVendorMap`), ה-onclick מעביר מספר שורה, והפונקציה מוצאת לפיו את המפתח האמיתי.

### מיגרציות
כל מיגרציה היא שורה בטבלה `MIGRATIONS` ב-`app.js` ומסומנת ב-flag של localStorage (`migration_*`). רצה פעם אחת בהפעלה ואז מדלגת, ורצה שוב אחרי שחזור של גיבוי שלא עבר אותה (`docs/dev/sync.md`). למחיקה ידנית לבדיקה — DevTools → Application → LocalStorage.

### סכום, תאריך, ביטול — הכללים שנוגעים בכל קוד מסך (מאז 1.55.0)
- סכום מוצג רק דרך `formatCurrency`/`formatCurrencyPlain`, ונקרא מהמשתמש רק דרך `parseAmountValue`. לא מדביקים סימן מבחוץ.
- תאריך וחודש מוקלדים בשדות עם מסכה, בלי `type="date"`/`type="month"`/`type="number"` לסכומים.
- שינוי בנתונים עטוף ב-`undoable(keys, change)`, והטוסט מציע "בטל".
- אחסון חדש של נתוני משתמש נכנס ל-`BACKUP_FIELDS`, אחרת הוא אובד בגיבוי ובסנכרון.
- פנייה ניטרלית, כפתור הוא שם פעולה, בלי אנגלית. הפירוט והרכיבים המשותפים: `docs/dev/ui.md`.

## עקרונות לפי אזור — לקרוא לפני שינוי באזור

עקרונות התכנון של כל אזור — למה הוא בנוי כך, מה הוכרע ומה כבר נשבר — עברו כלשונם ל-`docs/dev/`,
כדי שהקובץ הזה, שנטען בכל סשן, יישאר קצר. הם מחייבים בדיוק כמו מה שכתוב כאן. מה שנשאר למעלה
חל על כל האפליקציה.

- **לפני שינוי באזור — קוראים את הקובץ שלו** (הטבלה). שינוי שנוגע בכמה אזורים — את כולם.
- **לפני שינוי בקובץ קוד — `grep -l` ב-`docs/dev/` על שם הקובץ ועל שמות הפונקציות שמשנים**, וקוראים כל
  מסמך שעולה. כך לא מפספסים עיקרון שנכתב באזור אחר.
- הערה בקוד שמפנה ל-"CLAUDE.md" (למשל ב-`core.js`) — העיקרון נמצא כאן או בקובץ שבטבלה.
- הכרעה חדשה באזור — נכתבת בקובץ שלו. כלל שחל על כל האפליקציה — כאן.

| הסעיפים | הקובץ | בעיקר כשנוגעים ב- |
|---|---|---|
| החזרים הם זרם שלישי (refunds) · מה שלי · Cross-account mirror pattern · Category flags · מדדי התקופה · השוואה לתקופה אחרת · Analysis scope ≠ Dashboard scope · נטרול קטגוריות בניתוח · יתרה מחודש קודם · תקציב ומה נחשב חריגה · רצועת המדדים בלוח הבקרה · דוח התזרים · התאמת יתרה | `docs/dev/calculations.md` | `core.js`, `dashboard.js`, `analysis.js`, `budget.js`, `reports.js` — כל חישוב של הכנסה, הוצאה, יתרה או חיסכון |
| Import = reconciliation · פורמט מדד התשלומים · תשלומים — מחזור החיוב · שיוך ידני לחודש (`monthOverride`) · date מול billingMonth · כשאין מזהה בדוח · `txmExplain` · תבניות קיימות · זיהוי חשבון מהדוח | `docs/dev/import.md` | `import.js`, `source.js`, `txmatch.js`, `detect.js`, `transactions.js`, `templates.js`, `getTxEffectiveMonth` |
| הרשימה, הסכום, המועד הבא, מתי הופסק | `docs/dev/recurring.md` | `recurring.js`, `getAllRecurring`, `recurringMonthlyTotals`, `tests/recurring.test.mjs` |
| סנכרון Drive · מה נשמר בגיבוי · שחזור · מיגרציות · שני חלונות פתוחים | `docs/dev/sync.md` | `drive.js`, `merge.js`, `backupLocal.js`, `BACKUP_FIELDS`, `applyBackupData`, `MIGRATIONS` |
| סכומים ותאריכים · ניסוח · ביטול פעולה · ניווט · חלונות ומקלדת · צבע · נייד | `docs/dev/ui.md` | כל מסך: `ui.js`, `uikit.js`, `palette.js`, `mobile/`, `style.css`, `index.html` |
| הצעות לאישור · סיווג עם AI · הצ'אט | `docs/dev/agent.md` | `agent.js`, `chat.js`, `autocat.js`, `tests/agent.test.mjs`, `tests/chat.test.mjs` |
| עסקאות חשודות | `docs/dev/anomalies.md` | `anomalies.js`, `tests/anomalies.test.mjs` |
| Property documents · חיפוש מסמכים · שיוך מסמך לתשלום · תשלומים ומשכנתא | `docs/dev/property-docs.md` | `propertyDocs.js`, `property.js`, `drive.js` |
| דוחות — שתי ספריות SheetJS · PDF — כותרת | `docs/dev/reports.md` | `reports.js`, ייצוא Excel ו-PDF |

## Testing

יחידה (zero-deps, `node:test` + `vm` sandbox ב-`tests/helpers.mjs`) — זה מה
ש-CI מריץ:

```bash
node --test tests/*.test.mjs
```

שימו לב: `const` ברמת הקובץ חי ב-lexical scope של ה-vm ולא על אובייקט
ההקשר, ולכן קבועים נקראים דרך `ctx._eval('NAME')` ולא בדסטרוקטורינג.

smoke דפדפני (מריץ את כל המסכים מול שרת מקומי, דורש `playwright-core`):

```bash
python3 -m http.server 8000 &
node tests/smoke.mjs
```

בדיקה ידנית:

```bash
python3 -m http.server 8000
```

פתח `http://localhost:8000`, DevTools → Application → LocalStorage לניטור מיגרציות (`migration_*`).
