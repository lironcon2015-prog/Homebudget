# ספריות וגופן שנשמרים בתוך האפליקציה

הקבצים כאן הם עותקים מדויקים של הקבצים שהמפיצים פרסמו, בלי שינוי. הם נשמרים כאן ולא נטענים מאתר
חיצוני כדי שהאפליקציה תעבוד בלי רשת, וכדי שגרסה לא תתחלף בלי שבדקנו אותה.

| קובץ | גרסה | מקור | רישיון | sha256 |
|---|---|---|---|---|
| `chart-4.6.3.min.js` | Chart.js 4.6.3 | npm `chart.js`, `dist/chart.umd.min.js` | MIT (בראש הקובץ) | `aa7281a46b2bee72d57d87f710ff7d4e085b6c44681b0eb79556dd2513c96ea8` |
| `xlsx-0.20.3.min.js` | SheetJS 0.20.3 | `cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js` | Apache 2.0 (`LICENSE-sheetjs.txt`) | `cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41` |
| `xlsx-js-style-1.2.0.min.js` | xlsx-js-style 1.2.0 | npm `xlsx-js-style`, `dist/xlsx.bundle.js` | Apache 2.0 (`LICENSE-sheetjs.txt`) | `1c7abf2993ff2cd61e508f9268e9acda0098c9796f3925d2ba0d2579072653e2` |
| `heebo-hebrew.woff2`, `heebo-latin.woff2` | Heebo (גופן משתנה, 100–900) | npm `@fontsource-variable/heebo` 5.3.1 | OFL 1.1 (`LICENSE-heebo.txt`) | `f1f7cfae…`, `50dae2e1…` |

**החלפת גרסה:** מספר הגרסה הוא חלק משם הקובץ, ולכן אין `?v=`. מוסיפים את הקובץ החדש, מוחקים את הישן,
ומעדכנים את השם ב-`index.html` (גרפים), ב-`ui.js` (אקסל), ב-`ASSETS` שב-`sw.js` וכאן.

למה שתי ספריות אקסל — `docs/dev/reports.md`. SheetJS מפיצה גרסאות חדשות רק מהאתר שלה; העותק ב-npm נעצר
ב-0.18.5, שיש בה פרצות מוכרות בקריאת קבצים.
