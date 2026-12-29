# hibiki на iOS — ROADMAP

**Статус:** рабочий документ, не обещание сроков.
**Дата:** 29 декабря 2026.
**Ветка:** `ios`.
**База:** `e101ff93`.
**Устройство для проверки:** iPhone SE (2-е поколение), iOS 27.3.1.
**Связанные документы:** [`BUILD_REPORT.md`](./BUILD_REPORT.md), локальный
`~/.local/share/3utools-anisette-proxy/PATCH.md` (подпись, в публичный репозиторий не кладётся).

Оценки — в человеко-днях одного агента, включая цикл «сборка в CI → подпись → установка».
Без Mac этот цикл занимает 15–20 минут и не даёт отладчика, поэтому нативные оценки
намеренно завышены.

## Содержание

- [0. Краткий итог](#0-краткий-итог)
- [1. Откуда стартуем](#1-откуда-стартуем)
- [2. Ограничения и их следствия](#2-ограничения-и-их-следствия)
- [3. Принципы](#3-принципы)
- [4. Направления работ](#4-направления-работ)
- [5. Этапы](#5-этапы)
- [6. Соответствие BUILD_REPORT.md](#6-соответствие-build_reportmd)
- [7. План тестирования](#7-план-тестирования)
- [8. Релиз и подпись](#8-релиз-и-подпись)
- [9. Риски](#9-риски)
- [10. Решения и открытые вопросы](#10-решения-и-открытые-вопросы)
- [11. Вне области работ](#11-вне-области-работ)
- [12. Ближайшие шаги](#12-ближайшие-шаги)
- [13. Журнал спайков](#13-журнал-спайков)
- [14. Карта файлов](#14-карта-файлов)

---

## 0. Краткий итог

Из 18 строк раздела «Что НЕ будет работать» в `BUILD_REPORT.md`:

- **4 невозможны в принципе** на iOS в текущей модели распространения: APK-источники,
  Discord RPC, самообновление приложения, настоящий APNs-push.
- **6 делаются за 1–3 дня каждая**: deep links, внешние ссылки, ориентация/keep-awake,
  бэкап, баннер профиля, кнопка «скачать обновление».
- **5 требуют среднего проекта (1–3 недели)**: аккаунт YummyAnime, трекеры, скачивания,
  синхронизация с ПК, прокси.
- **1 крупный**: локальные уведомления (W7).
- **P0 снял два больших риска:** PiP и фоновый звук работают в web-плеере на устройстве,
  нативный AVPlayer не обязателен; DASH играет через `ManagedMediaSource` + dash.js,
  осталась интеграция в `dashSource.ts`.
- **Обходы для APK-источников**: JS-порты отдельных источников или удалённый
  extension-host на ПК.

Рекомендуемый первый этап — **P1 «Идентичность и навигация»**: один WKWebView-мост
плюс три официальных плагина Capacitor закрывают аккаунт, комментарии, синк с сайтом,
Cloudflare, все три трекера и deep links. Это лучший баланс «эффект / риск».

---

## 1. Откуда стартуем

### 1.1. Что уже работает

- Приложение собрано в CI, подписано бесплатным Apple ID, установлено на iPhone.
- Проходят: запуск, онбординг, каталог YummyAnime, страница тайтла, выбор озвучки,
  воспроизведение HLS через Kodik в нативном `<video>` WKWebView.
- Локальная SQLite (`sql.js`), история, библиотека, прогресс — работают.
- Резолверы Kodik (HLS) и Aksor (обычно DASH) живут в общем ядре
  (`src/core/builtin/resolvers.ts`), без APK-расширения.
- **4.2.0:** реализован нативный транспорт скачиваний `HibikiDownloads` и iOS-порт
  `DownloadTransferPort`; проверка скачивания Kodik-серии на устройстве ещё идёт.

### 1.2. Как устроен порт

Общее ядро (`src/core`) не знает платформу: оно получает её через `Platform`
(`src/platform/types.ts`) и `getPlatform()` (`src/core/platform.ts`). Порт iOS —
`src/platform/ios/`:

| Файл | Что делает |
|---|---|
| `index.ts` | собирает `Platform`: пути, файлы, БД, HTTP, плеер, события |
| `bootstrap.ts` | поднимает ядро в WebView и публикует `window.hibiki` |
| `files.ts` | `@capacitor/filesystem`, `Directory.Data` |
| `db.ts` | `sql.js`, файл `Documents/hibiki.db` |
| `http.ts` | `CapacitorHttp` (нативный URLSession) |
| `downloads.ts` | `DownloadTransferPort` через `HibikiDownloads`; `fileUrl` и плейлисты для плеера |

Всё, чего нет, — заглушки в `index.ts` и `bootstrap.ts`:

| Возможность | Сейчас | Где |
|---|---|---|
| Web-логин, Cloudflare | `browser.login` → `[]`, `solveChallenge` → `null` | `src/platform/ios/index.ts` |
| Скачивания | Транспорт есть; идёт проверка на устройстве | `src/platform/ios/downloads.ts`, `ios/plugins/hibiki-downloads/` |
| Синхронизация с ПК | `syncTransport` отсутствует | `src/platform/ios/index.ts` |
| Системные уведомления | `newEpisodes.notify` → `false` | `src/platform/ios/bootstrap.ts` |
| Бэкап | `backup.create/restore` → `null` | `src/platform/ios/bootstrap.ts` |
| Ориентация, keep-awake | блока `device` нет вообще | `src/platform/ios/bootstrap.ts` |
| Обновление приложения | `appInstaller` отсутствует, `openExternal` через `window.open` | `src/platform/ios/index.ts` |
| APK-источники | `apkSources` отсутствует | `src/platform/ios/index.ts` |

### 1.3. Что уже готово в общем ядре и ждёт только моста

- YummyAnime объявляет `ACCOUNT`, `COMMENTS`, `REVIEWS`, `LIBRARY_SYNC`,
  `ACTIVITY_SYNC`, `HISTORY_SYNC`, `NOTIFICATIONS`
  (`src/shared/builtInSources.ts:25`). Логин — web-cookie `yummy_token`
  (`webLoginUrl`, `webLoginSuccessCookie`), обработчик — `runtime.loginWeb`
  (`src/core/extensions/runtime.ts:387`).
- Трекеры: `beginSignIn` / `completeSignIn` с PKCE, state и `hibiki://`-редиректом
  (`src/core/tracking/oauth.ts`). AniList — implicit token, MAL и Shikimori — code + PKCE.
  Client ID и секреты уже передаются в iOS-CI (`.github/workflows/ios.yml:43`).
- Deep links: парсер `src/core/deepLink.ts`, роутинг `DeepLinkHandler.tsx`,
  на Android — слушатель `HibikiApp.addListener("deepLink")`
  (`src/platform/android/bootstrap.ts:297`).
- HLS-скачивание: `src/core/api/downloads.ts` уже умеет TS, fMP4, отдельную аудиодорожку,
  resume, субтитры и оценку размера.
- Протокол синхронизации: `src/core/sync/protocol.ts`, TCP 47652, UDP-дискавери 47653.
- Бэкап: формат и логика — `src/main/backup.ts` (БД, расширения, localStorage; без скачанных файлов).
- Уведомления о новых сериях: `checkDue` и колокольчик — `src/core/newEpisodes/`,
  `newEpisodes.notify` уже вызывается из UI (`src/renderer/src/lib/newEpisodes.ts:66`).

### 1.4. Чего в iOS-проекте пока нет

- В `UIBackgroundModes` уже есть `audio` (P0); режима `fetch` для фоновых задач ещё нет.
- Плагинов `@capacitor/app`, `@capacitor/browser`, `@capacitor/local-notifications`,
  `@capacitor/screen-orientation`, `@capacitor/share`, `@capacitor/file-transfer`.
- Фонового `URLSession` для скачиваний: сейчас трансфер идёт, пока приложение активно.
- Лимита хранилища и проверки свободного места для скачанных серий.
- `NSLocalNetworkUsageDescription` для синхронизации.

Механизм собственных Swift-плагинов без Xcode уже есть: `ios/plugins/`, W0 ниже.

---

## 2. Ограничения и их следствия

| Ограничение | Следствие |
|---|---|
| **Нет Mac.** Сборка только в GitHub Actions (`macos-26-intel`), отладчика и симулятора нет. | Любой Swift пишется вслепую. Цикл правки — 15–20 минут. Нативные фичи должны быть маленькими и с явными логами. Везде, где есть официальный плагин, свой не пишем. SwiftPM-пакеты и checkouts кешируются между запусками (`actions/cache`), но первый запуск после смены зависимостей всё равно тянет `ion-ios-filesystem` с GitHub. |
| **Бесплатный Apple ID, подпись 7 дней.** | Каждый релиз — переподписать и переустановить. Нельзя рассчитывать на Push Notifications, Associated Domains, App Groups. Background Modes, локальные уведомления, Keychain, локальная сеть — доступны. |
| **Публичный GitHub-репозиторий.** | Никаких секретов, Apple ID, сертификатов и `PATCH.md` в репозитории. Клиентские секреты трекеров и так попадают в бандл — это осознанно, но новые секреты не добавляем. |
| **Минимальная iOS 16.4.** | Всё, что появилось в 17.1+ (`ManagedMediaSource`), должно быть за feature-detect и не ломать 16.4. |
| **Распространение сайдлоадом.** | App Store Review не мешает, но и установить обновление автоматически нельзя. Пользователь ставит IPA через 3uTools/AltStore. |
| **Сайты-источники меняются.** | Любой резолвер/парсер — хрупкий. Нужны логи и быстрый выпуск. |
| **Юридическая сторона.** | Скачивание и обход защит — на ответственности пользователя. В коде не появляется обход DRM. |

---

## 3. Принципы

1. **Расширяем порты, а не форкаем ядро.** Новая возможность iOS — это реализация
   `BrowserPort`, `DownloadTransferPort`, `SyncTransportPort` и т.п. UI не должен
   ветвиться по `platform === "ios"` там, где можно объявить capability.
2. **Официальный плагин раньше своего.** Свой Swift — только если API действительно
   нет (WKWebView с cookie, AVPlayer, proxy).
3. **Маленькие нативные шаги.** Один плагин — один релиз. Не тащить три нативных
   изменения в одну сборку: без отладчика искать причину краша невозможно.
4. **Feature gate, а не «сломается — увидим».** Для iOS 16.4 и для отсутствующих
   возможностей — явные проверки и понятные ошибки в UI.
5. **Логи — часть фичи.** Каждый мост пишет в общий лог: открыли окно, получили cookie,
   скачали сегмент, подключились к ПК. Без этого на устройстве ничего не проверить.
6. **Релиз = бамп версии.** Иначе `checkForUpdate` и установка двух сборок с одинаковым
   номером путаются. Один этап — одна версия (например, 4.1.0, 4.2.0).

---

## 4. Направления работ

Легенда приоритетов: **P0** — фундамент/спайк, **P1** — первый релиз, **P2** — второй,
**P3** — крупный, **P4** — опционально/обход.

---

### W0. Нативный цикл сборки и упаковка плагинов — P0

**Зачем.** Сейчас в проекте нет ни одного собственного Swift-плагина. Чтобы добавить
WKWebView-мост, нужно понять, как файл попадает в target без Xcode. Если это не решить
сразу, каждая нативная фича будет упираться в ручную правку `project.pbxproj`.

**Что сделать.**

1. Проверить путь «локальный npm-пакет с `file:`-зависимостью»:
   - создать `ios/plugins/hibiki-probe/` с `package.json`, `ios/Sources/...`,
     `Package.swift`, `dist/esm/index.js` и `dist/esm/definitions.d.ts`;
   - добавить в корневой `package.json`: `"hibiki-probe": "file:ios/plugins/hibiki-probe"`;
   - `npm install`, `npx cap sync ios`;
   - убедиться, что `ios/App/CapApp-SPM/Package.swift` получил зависимость, а
     `ios/App/App/capacitor.config.json` — класс плагина;
   - собрать в CI, вызвать `HibikiProbe.ping()` на устройстве.
2. Если CLI не подхватывает локальный пакет — запасной путь:
   - скрипт на Ruby (`xcodeproj` gem) или Node, который добавляет `.swift` в
     `PBXSourcesBuildPhase` и `PBXFileReference`;
   - либо один раз вручную добавить папку `Plugins/` как synchronized folder
     (Xcode 16+), чтобы новые файлы подхватывались без правки pbxproj.
3. Зафиксировать конвенцию: `ios/plugins/<name>/` — исходники, `src/platform/ios/` —
   TS-адаптер порта.
4. Проверить инструменты наблюдения на Linux:
   - `idevicesyslog` (libimobiledevice) — системный лог устройства;
   - `ios-webkit-debug-proxy` + Chrome DevTools — WebView;
   - 3uTools — установка и базовый лог.
5. Добавить в CI шаг сохранения `dSYM`, если понадобится символизация крашей.

**Готово, когда:** тривиальный плагин вызывается из JS на устройстве, а его исходники
лежат в репозитории и собираются без ручных действий в Xcode.

**Статус на 29.12.2026:** W0 закрыт. Локальный пакет `ios/plugins/hibiki-probe`
подключён через `file:`-зависимость; `npx cap sync ios` добавляет `HibikiProbe` в
`ios/App/CapApp-SPM/Package.swift` и `HibikiProbePlugin` в `packageClassList`.
CI собрал 4.1.0 ([run 52449379629](https://github.com/shfaray/hibiki/actions/runs/52449379629)),
`HibikiProbePlugin` есть в бинарнике, а на устройстве `HibikiProbe.ping()` вернул
`pong`, `info` — модель, iOS 27.3.1 и `backgroundModes=["audio"]`.

**Оценка:** 2–4 дня.
**Риск:** Capacitor CLI может не считать `file:`-пакет плагином. Тогда — скрипт правки
pbxproj, это ещё 1–2 дня.

---

### W1. WKWebView-мост: логин, cookie, Cloudflare — P1

**Зачем.** Это самый выгодный пункт. Один плагин закрывает:

- вход в YummyAnime и всё, что он включает: профиль, комментарии, рецензии, оценки,
  синхронизацию библиотеки, активности, историю, ленту уведомлений сайта;
- прохождение Cloudflare для встроенного источника;
- основу для OAuth-окна трекеров (хотя там лучше ASWebAuthenticationSession).

**Что уже есть.** `BrowserPort` (`src/platform/types.ts`), вызовы
`runtime.loginWeb` и `cloudflare.solveChallenge/openSite`. На Android это
`HibikiBrowser` с `open/show/eval/cookies/userAgent/close` и событием `closed`
(`src/platform/android/browser.ts`).

**Что сделать.**

1. Swift-плагин `HibikiBrowser` (или `hibiki-browser`):
   - `open({ key, url, headers?, clearOrigin? })` — показать `WKWebView` в
     `UIViewController` поверх текущего;
   - `eval({ key, js })` — `evaluateJavaScript`;
   - `cookies({ url })` — `WKWebsiteDataStore.default().httpCookieStore.getAllCookies`,
     фильтр по домену/пути, вернуть `name/value/domain/path/secure/httpOnly`;
   - `userAgent()` — `navigator.userAgent` или `webView.value(forKey: "userAgent")`;
   - `show`, `close`, событие `closed` (кнопка «Готово» / dismiss);
   - `WKUIDelegate.createWebViewWith` — чтобы не терять `target="_blank"`;
   - решение по data store: общий `default()` для логина и Cloudflare, чтобы куки
     переживали перезапуск; при необходимости — `nonPersistent()` для челленджа.
2. TS-адаптер `src/platform/ios/browser.ts`:
   - `login(sourceId, url, successCookieName)` — открыть, опрашивать куки раз в 500 мс,
     вернуть при появлении `yummy_token`, закрыть окно, таймаут 5 минут;
   - `solveChallenge(url)` — открыть, ждать `cf_clearance` или закрытия, вернуть
     `ChallengeSession` (cookies, cookieHeader, userAgent);
   - `openSite(url)` — открыть, ждать закрытия, вернуть все куки;
   - `dispose()` — закрыть все окна.
3. Подключить в `createIosPlatform` вместо заглушки.
4. Проверить, что `cloudflare.ts` применяет полученные куки к запросам встроенного
   источника (механизм `withClearance` уже есть; для APK был `applyClearance`, для
   встроенных — общий).
5. Логи: `browser: open <host>`, `browser: cookie <name>`, `browser: closed`.

**Готово, когда:**

- Settings → аккаунт YummyAnime → вход открывает окно, после логина карточка профиля
  показывает ник и аватар;
- комментарий и оценка отправляются от аккаунта;
- включение «Синхронизировать библиотеку» отправляет статус;
- тайтл с Cloudflare-проверкой открывается после прохождения окна;
- куки не теряются после перезапуска приложения.

**Оценка:** 4–7 дней.
**Риски:**

- сайт может отдавать другую вёрстку/капчу для WKWebView — тогда UA и `clearOrigin`;
- логин может использовать popup/OAuth — нужен `createWebViewWith`;
- iOS 17+ ITP режет сторонние куки — для `ru.yummyani.me` это first-party, должно быть ок;
- токен живёт 2–3 дня, `api.ts` уже обновляет его — проверить, что обновление идёт
  через `CapacitorHttp` с сохранённым токеном.

---

### W2. Deep links, внешние ссылки, OAuth трекеров — P1

**Зачем.** Сейчас `hibiki://` зарегистрирован в `Info.plist`, а обработчика нет.
`app.openExternal` на iOS делает `window.open`, который в WKWebView может ничего не
делать. Из-за этого не работают ни deep links, ни возврат с OAuth-страницы трекера.

**Что уже есть.** `App.swift` уже вызывает `SceneDelegateProxy.shared.handle(openURL:)`
для `.onOpenURL` — то есть Capacitor получит URL, как только появится плагин `App`.
Парсер и роутинг deep links готовы.

**Что сделать.**

1. Добавить `@capacitor/app` и `@capacitor/browser`.
2. В `src/platform/ios/bootstrap.ts`:
   - `onDeepLinkWatch(callback)` — подписаться на `App.addListener("appUrlOpen")`,
     разобрать через `parseDeepLink`, отдать в callback;
   - холодный старт: `App.getLaunchUrl()` при инициализации;
   - `app.openExternal(url)` → `Browser.open({ url })` (SFSafariViewController);
   - `app.relaunch()` оставить как есть.
3. OAuth:
   - `beginSignIn` уже открывает URL через `app.openExternal`;
   - после `hibiki://mal-auth` / `hibiki://shikimori-auth` / AniList URL приходит в
     `appUrlOpen`; вызвать существующий `handleTrackingRedirect` / `completeSignIn`
     (найти точку на Android и повторить);
   - для чистого закрытия окна сделать маленький плагин `HibikiAuthSession` на
     `ASWebAuthenticationSession` (30–60 строк) или использовать community-плагин,
     если он есть под Capacitor 9. SFSafariViewController оставляет окно висеть.
4. Проверить AniList (implicit), MAL (PKCE + secret), Shikimori (PKCE + secret).
5. Проверить холодный старт: убить приложение, открыть `hibiki://watch/...` из Safari
   или `xcrun simctl` (на устройстве — через ссылку в заметках).

**Готово, когда:**

- `hibiki://watch/<source>/<anime>/<group>/<episode>` открывает серию из фона и с
  холодного старта;
- `hibiki://title/...` открывает тайтл;
- все три трекера подключаются, карточка аккаунта обновляется, токен переживает
  перезапуск;
- внешние ссылки из описаний открываются в нормальном браузере, а не молча.

**Оценка:** 2–4 дня (плюс 1–2 на ASWebAuthenticationSession).
**Риски:**

- MAL/Shikimori могут требовать https-redirect для новых клиентов; текущие
  `hibiki://...` уже используются Android-сборкой, значит зарегистрированы;
- SFSafariViewController может не закрыться сам после custom-scheme;
- `getLaunchUrl` на iOS возвращает URL только если плагин успел загрузиться — проверить
  порядок инициализации.

---

### W3. Ориентация, immersive, keep-awake — P1

**Зачем.** В `hibikiApi` уже есть `device.keepAwake`, `device.setOrientation`,
`device.setSystemBars`, но на iOS блока `device` нет вообще. В плеере есть меню
ориентации, которое сейчас ничего не делает.

**Что сделать.**

1. Добавить `@capacitor/screen-orientation` и `@capacitor/status-bar`.
2. Реализовать в `src/platform/ios/bootstrap.ts`:
   - `keepAwake(on)` — `UIApplication.shared.isIdleTimerDisabled`;
   - `setOrientation("landscape" | "portrait" | "sensor" | "auto")` —
     `ScreenOrientation.lock/unlock`;
   - `setSystemBars({ hidden, style })` — `StatusBar.hide/show` + стиль;
   - `onBack(callback)` — на iOS нет системной кнопки; вернуть no-op;
   - `minimize()` — no-op.
3. Проверить `Info.plist`: разрешённые ориентации уже есть; для iPhone SE
   `UISupportedInterfaceOrientations` включает портрет и оба ландшафта.
4. Проверить вызовы `__root.tsx:347` (keepAwake) и меню плеера.

**Готово, когда:** в полноэкранном плеере блокируется ландшафт, экран не гаснет во
время просмотра, статус-бар скрывается и возвращается, после выхода настройки
сбрасываются.

**Оценка:** 1–2 дня.
**Риски:** `screen-orientation` на iOS требует, чтобы `AppDelegate` возвращал маску;
проверить, что плагин не конфликтует с `AppDelegate.supportedInterfaceOrientationsFor`.

---

### W4. Бэкап и восстановление — P1

**Зачем.** Сейчас `backup.create/restore` — заглушки. На iOS нет доступа к папке
приложения, поэтому нужен share sheet / document picker.

**Что уже есть.** Формат `src/main/backup.ts`: JSON с `formatVersion`, `appVersion`,
`createdAt`, `dbBase64`, `extensions`, `localStorage`. Скачанные файлы намеренно не
входят. Восстановление закрывает БД, пишет файл, перезапускает.

**Что сделать.**

1. Вынести формат в общий модуль (если ещё не вынесен) или повторить на iOS:
   - `db.checkpoint()` перед чтением;
   - `files.readBytes(paths.database)` → base64;
   - рекурсивно собрать `paths.extensions`;
   - `localStorage` передаёт renderer, как на десктопе.
2. iOS-реализация:
   - `create`: записать `.hibikibackup` во временную папку, отдать через
     `@capacitor/share` (share sheet → «Сохранить в Файлы»);
   - `restore`: `@capawesome/capacitor-file-picker` или document picker, прочитать,
     подтвердить, `db.close()`, записать БД и расширения, вернуть localStorage,
     перезагрузить WebView.
3. UI уже есть; проверить, что кнопки не скрыты на mobile.
4. Ограничение размера: предупредить, если БД > 100 МБ; base64 в памяти.

**Готово, когда:** бэкап сохраняется в Файлы, приложение переустанавливается/чистится,
восстановление возвращает библиотеку, историю, настройки и источники (если они были).

**Оценка:** 2–3 дня.
**Риски:** `sql.js` после `close()` должен корректно открыться; восстановление
localStorage требует перезагрузки страницы; большие БД.

---

### W5. Скачивания и офлайн-воспроизведение — P2

**Зачем.** До 4.2.0 `downloads.fetchToFile` бросал «Downloads are not available on this
build». В 4.2.0 маршрут B реализован, но первая проверка на iPhone выявила блокер:
загрузка падает с `network error: unsupported URL`. Офлайн-воспроизведение и возобновление
пока не проверены. Общий загрузчик уже умеет HLS, resume, отдельную аудиодорожку и субтитры.

**Что уже есть.**

- `src/core/api/downloads.ts`: `downloadHls`, `downloadDirect`, `downloadSubtitles`,
  очередь, пауза, отмена, прогресс.
- `DownloadTransferPort` (`src/platform/types.ts`) и его iOS-адаптер
  `src/platform/ios/downloads.ts`.
- `ios/plugins/hibiki-downloads/`: `URLSession`-транспорт `open/pipe/cancel`, append,
  buffered, progress, Range.
- `downloadFileUrl` (`src/renderer/src/lib/hibiki.ts`) умеет `hibiki.downloads.fileUrl`;
  iOS отдаёт `capacitor://` на файл в `Documents`.
- `localFileLink` (`src/renderer/src/features/watch/localFileLink.ts`) на iOS пишет
  плейлист в Cache через `hibiki.downloads.playlistUrl`, а не отдаёт `data:`.

**Три маршрута.**

**A. Без своего Swift (быстрый).**
- `@capacitor/file-transfer` (или `Filesystem.downloadFile`) скачивает кусок во
  временный файл; для `append` — `Filesystem.readFile` + `appendFile` (base64).
- Плюс: нет нативного кода, быстрый старт.
- Минус: двойное I/O и base64 на каждом сегменте; память; медленно на больших файлах.
- Реализовать `DownloadTransferPort` в `src/platform/ios/downloads.ts`.
- `fileUrl` → `Capacitor.convertFileSrc`.
- Для локального HLS: вместо `data:` писать `.m3u8` рядом с эпизодом и отдавать через
  `convertFileSrc`; сегменты — absolute `capacitor://localhost/_capacitor_file_/...`.

**B. Свой Swift-транспорт (правильный).**
- Плагин `HibikiDownloads` по образцу Android: `open/pipe/cancel` + прогресс;
- `URLSession` delegate пишет чанки в `FileHandle`, поддерживает append и `buffered`;
- быстрее, без base64, можно добавить background `URLSession`;
- плюс локальная раздача файлов: `WKURLSchemeHandler` для `hibiki-download://` с
  поддержкой Range **или** встроенный HTTP-сервер на 127.0.0.1.

**C. Нативный плеер + `AVAssetDownloadTask` (после W8).**
- Apple сам скачивает HLS для офлайн-просмотра, файлы играет только AVPlayer.
- Минус: нельзя экспортировать, завязано на нативный плеер, долго.
- Плюс: надёжнее всего, PiP/фон бесплатно.

**Выбранный маршрут:** B. Спайк A подтвердил воспроизведение, но base64 на каждом
сегменте и отсутствие Range для больших MP4 делают его плохим для реальных серий.
В 4.2.0 B реализован; A остаётся запасным, C — только если понадобится нативный плеер.

**Спайк (пройден 29.12.2026):**

1. Взять готовый `.ts`/`.m4s` (или скачать вручную), положить в `Documents`.
2. Открыть в WKWebView через `Capacitor.convertFileSrc`:
   - прямой `<video src>`;
   - HLS-плейлист `.m3u8` с абсолютными `capacitor://`-сегментами;
   - проверить seek (Range), звук, отдельную аудиодорожку.
3. Если кастомная схема не работает для AVFoundation — проверить локальный HTTP-сервер
   (можно поднять на 127.0.0.1 через Network.framework или GCDWebServer).

**Шаги реализации (маршрут A/B):**

1. [x] `src/platform/ios/downloads.ts` — порт.
2. [x] `createIosPlatform`: `downloads`, `fileUrl`; `playlistUrl` для iOS.
3. [x] `localFileLink`: для iOS писать плейлист файлом, а не `data:`.
4. [ ] Очередь и прогресс уже есть; проверить, что события доходят на устройстве.
5. [ ] Хранилище: `paths.downloads` внутри `Documents`; показать размер, удаление.
6. [ ] Фон: iOS приостановит JS при уходе в фон. Либо `URLSession` background (B), либо
   честно писать «скачивание продолжится, когда приложение откроется» (A).
7. [ ] Проверить нехватку места и отмену.

**Готово, когда:** эпизод Kodik скачивается, приложение убивается, авиарежим, эпизод
играет; перемотка работает; субтитры на месте; повторный запуск продолжает с места
паузы; удаление чистит все части.

**Статус 4.2.0 (29.12.2026):** реализован iOS-транспорт `HibikiDownloads`:
`URLSession` с `open/pipe/cancel`, append для HLS-сегментов, progress и Range для MP4;
`DownloadTransferPort` подключён, `fileUrl` идёт через Documents, сгенерированный
`.m3u8` пишется в Cache. CI собрал IPA; базовые проверки прошли. Первая проверка на
устройстве: загрузка не работает (`network error: unsupported URL`). Следующий фикс
нормализует и валидирует URL перед передачей в URLSession; затем нужен повторный CI и
тест на том же эпизоде. Только после этого проверять авиарежим, seek, паузу/продолжение,
удаление и нехватку места. Не считать W5 проверенным на устройстве до полного прохода.

**Статус после 4.1.1 (29.12.2026):** локальный MP4, TS-HLS и fMP4-HLS играют через
`capacitor://`; TS проверен и с относительными, и с абсолютными URL сегментов.
Seek по локальному плейлисту работает, `seekable=0.00-6.00`. Ошибка первого прогона
была в лаборатории: Capacitor отдаёт media-расширения (`.mp4`) как `URLResponse`,
поэтому `fetch` видит status 0. После исправления маршрут A подтверждён по
воспроизведению; остались очередь, resume и реальные размеры сегментов.

**Оценка:** A — 5–8 дней; B — 10–15 дней; C — вместе с W8.
**Риски:** AVFoundation и кастомные схемы; `data:`-плейлисты; размер сегментов; фон;
iOS может удалить файлы при нехватке места — предусмотреть проверку свободного места,
лимит хранения и понятную ошибку.

---

### W6. Синхронизация телефона с компьютером — P2

**Зачем.** На Android есть `syncTransport`: TCP-запросы, UDP-дискавери, pairing.
На iOS его нет, поэтому экран синхронизации бесполезен.

**Что уже есть.** `src/core/sync/protocol.ts`:
- TCP 47652, UDP 47653;
- 4-байтовая длина + JSON;
- `pair-hello`, `pair-confirm`, `sync`, `unpair`;
- шифрование `Sealed` (`src/core/sync/crypto.ts`);
- десктоп слушает (`src/main/sync.ts`), Android ходит через `HibikiSync`.

**Два маршрута.**

**A. WebSocket (быстрее, без Swift).**
- Добавить в Electron `ws`-сервер (порт 47654 или тот же 47652) и обернуть тот же
  обработчик протокола;
- на iOS — обычный `WebSocket` из WKWebView;
- дискавери: ручной ввод адреса или QR-код с `host:port` и кодом пары;
- pairing-код уже есть в UI.
- Плюс: ноль нативного кода, легко тестировать.
- Минус: десктоп должен быть обновлён; mDNS/Bonjour не будет.

**B. Swift Network.framework (как Android).**
- `NWConnection` для TCP, UDP-broadcast для дискавери;
- API повторяет `HibikiSync`;
- плюс: работает с текущим десктопом без изменений, есть автопоиск.
- минус: нативный код, разрешение локальной сети, отладка вслепую.

**Рекомендация:** A, если не критичен автопоиск. B — если хочется «как на Android».

**Что сделать (A):**

1. В `src/main/sync.ts` поднять WS-сервер, переиспользовать `handleMessage`.
2. В `src/platform/ios/` добавить `sync.ts` с `SyncTransportPort`:
   - `request(host, port, message)` → открыть WS, отправить, дождаться ответа, закрыть;
   - `discover` → вернуть пусто (или ручной адрес);
   - `deviceName` → `UIDevice.current.name` через плагин или `navigator.userAgent`.
3. UI: экран «Подключить устройство» уже есть; добавить ввод адреса и QR.
4. `Info.plist`: `NSLocalNetworkUsageDescription`.
5. Проверить ATS: `NSAllowsArbitraryLoads` уже true, `ws://` пойдёт.

**Готово, когда:** телефон и ПК сопрягаются по коду, библиотека/история синхронизируются
в обе стороны, после перезапуска соединение восстанавливается, «Забыть устройство»
работает.

**Оценка:** A — 7–10 дней; B — 10–14 дней.
**Риски:** локальная сеть на iOS может быть запрещена пользователем; firewall на ПК;
WS и текущий framed-протокол нужно аккуратно совместить; шифрование не трогаем.

---

### W7. Локальные уведомления о новых сериях — P2

**Зачем.** `newEpisodes.notify` на iOS возвращает `false`. Настоящий APNs требует
платного аккаунта и сервера, но локальные уведомления по фоновой проверке — можно.

**Что уже есть.** `src/core/newEpisodes/checker.ts` (`checkDue`, `listNotices`),
`src/renderer/src/lib/newEpisodes.ts` вызывает `api.notify`, Android показывает
уведомления через `HibikiApp.notifyNewEpisodes`.

**Что сделать.**

1. Добавить `@capacitor/local-notifications`.
2. `newEpisodes.notify(items, labels)`:
   - запросить разрешение;
   - создать канал/группу (на iOS каналов нет, только permission);
   - запланировать немедленные уведомления;
   - по тапу открыть deep link (`hibiki://watch/...` или `hibiki://title/...`).
3. Фоновая проверка:
   - кандидат — `@capacitor/background-runner` (проверить совместимость с Cap 9);
   - иначе маленький Swift-плагин на `BGAppRefreshTask` + `BGTaskScheduler`;
   - в `Info.plist`: `BGTaskSchedulerPermittedIdentifiers`, `UIBackgroundModes: fetch`;
   - задача вызывает JS-функцию `checkDue` и `notify`.
4. `ensurePermission` / `openNotificationSettings` — реализовать.
5. Сайтовые уведомления (комментарии, ответы) появляются только после W1; их можно
   показывать тем же механизмом.

**Готово, когда:** новая серия появляется в колокольчике и приходит локальное
уведомление (в течение нескольких часов/дня, как решит iOS); тап открывает тайтл;
разрешение запрашивается один раз; в настройках есть ссылка на системные настройки.

**Оценка:** 3–5 дней.
**Риски:** iOS решает сама, когда давать фон — «мгновенных» пушей не будет; Background
Runner может не работать в свободной подписи; после перезапуска задачи нужно
перерегистрировать.

---

### W8. Фон, PiP и AirPlay — P3 (нативный плеер — запасной)

**Итог P0.** Web-`<video>` в WKWebView **не останавливается** в фоне: с
`UIBackgroundModes: audio` и `AVAudioSession .playback` звук идёт при заблокированном
экране, PiP через `webkitSetPresentationMode` работает. Нативный `AVPlayer` нужен только
как запасной путь для AirPlay, продвинутых кодеков или если web-плеер где-то не устроит.

**Что уже есть.** `VideoPlayer.tsx` на `<video>`; для iOS `hlsSource.ts:59` принудительно
отдаёт источник элементу (`elementOwnsSourceRef.current = true`); `PlayerPort` на iOS —
pass-through; в `Info.plist` уже есть `UIBackgroundModes: audio`, в P0 добавлен
`HibikiProbe.setAudioSession`.

**Спайк (пройден 29.12.2026).**

1. Добавить `UIBackgroundModes: audio` и `AVAudioSession` category `.playback`.
2. Проверить, продолжает ли `<video>` звук при блокировке экрана и сворачивании.
3. Проверить `video.webkitSetPresentationMode("picture-in-picture")` на iPhone.
4. Проверить `AVPictureInPictureController` с `AVPlayerLayer`.
5. Записать результат: в P0 фоновый звук и PiP заработали без нативного плеера, поэтому
   W8 сведён к настройкам; полный нативный плеер остаётся запасным вариантом.

**Если нужен нативный плеер.**

1. Swift-плагин `HibikiPlayer`:
   - `open({ url, headers, startPositionMs, subtitles, audioTrack, title })`;
   - `AVPlayer` + `AVPlayerLayer`/`AVPlayerViewController`;
   - события: `timeupdate`, `duration`, `ended`, `error`, `pipChanged`, `fullscreen`;
   - методы: `play/pause/seek/setRate/setVolume/selectAudio/selectSubtitle`;
   - PiP: `AVPictureInPictureController` + `UIBackgroundModes: audio`;
   - AirPlay: `AVRoutePickerView` / `allowsExternalPlayback`.
2. Интеграция с UI:
   - либо полноэкранный нативный экран со своими контролами (рекомендуется: проще и
     надёжнее, но нужно повторить меню качества/озвучек/субтитров/пропусков);
   - либо нативная поверхность под прозрачным WebView (хрупко, не рекомендуется).
3. Заголовки:
   - `AVURLAsset` с `AVURLAssetHTTPHeaderFieldsKey` (работает, но приватный ключ;
     проверить на текущей iOS);
   - альтернатива — локальный прокси, который добавляет Referer/User-Agent.
4. Прогресс и resume: связать с `watchHistory`, `useProgressAndPresence`.
5. Пропуск опенинга/эндинга: сегменты уже приходят в `PlayerLink`; отрисовать кнопки
   поверх нативного плеера или в нативном UI.
6. Субтитры: `AVPlayerItem` с `AVMediaSelectionGroup` или `AVPlayerItemLegibleOutput`.

**Готово, когда:** PiP и фоновый звук работают в web-плеере (нативный — только если
понадобится), AirPlay видит устройство, перемотка и resume работают, Kodik HLS не
регрессировал, меню озвучек/качества доступно.

**Статус после 4.1.1 (29.12.2026):** спайк положительный. `AVAudioSession`
переключается в `.playback/.moviePlayback`, `backgroundModes=["audio"]`, маршрут
`Speaker:Speaker`. PiP через `webkitSetPresentationMode("picture-in-picture")` работает;
звук продолжается при **заблокированном экране** (проверено на устройстве). Нативный
`AVPlayer` для базового PiP/фона не нужен: W8 сокращается до настроек, обработки
прерываний и проверки AirPlay. Оценка ниже (15–30 дней) относится только к запасному
варианту с собственным плеером.

**Оценка:** web-путь 2–4 дня; нативный запасной — 15–30 дней.
**Риски:** без Mac нативный путь дорогой; повторить функциональность web-плеера
сложно; заголовки; выбор аудиодорожки; DASH AVPlayer не умеет; субтитры; PiP требует
background mode; App Store не при чём, но подпись должна включать mode (Info.plist,
не entitlement).

---

### W9. DASH через ManagedMediaSource — P2/P3

**Зачем.** Aksor-only тайтлы сейчас, скорее всего, не играют: на iOS нет `MediaSource`,
а `hlsSource.ts` принудительно уходит на нативный HLS.

**Что известно.** Safari 17.1+ (и, вероятно, WKWebView) поддерживает
`ManagedMediaSource`; dash.js v5 про него знает (в коде есть `disableRemotePlayback`,
необходимый для MMS). Но гарантии для WKWebView нет — нужен спайк.

**Спайк (2–3 дня).**

1. Открыть тестовую страницу в приложении (или через `ios-webkit-debug-proxy`):
   - `'ManagedMediaSource' in window`;
   - `MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E"')`;
   - создать `ManagedMediaSource`, `URL.createObjectURL`, отдать в `<video>`.
2. Подключить dash.js 5.3 к MMS, проверить `.mpd` Aksor.
3. Проверить AirPlay/`disableRemotePlayback` и поведение в фоне.

**Если работает:**

- в `dashSource.ts` выбрать MMS при наличии;
- в `hlsSource.ts` не форсировать element для DASH;
- feature-detect по `ManagedMediaSource`, а не по версии iOS;
- на 16.4–17.0 оставить понятную ошибку.

**Если не работает:**

- проверить, отдаёт ли Aksor HLS-манифест параллельно с DASH; если да — предпочитать HLS
  на iOS (дешёвая победа);
- иначе оставить DASH неподдерживаемым и скрыть такие плееры на iOS.

**Готово, когда:** Aksor-тайтл играет (или явно и понятно не предлагается), Kodik не
сломан, на 16.4 приложение не падает.

**Статус после первого запуска (29.12.2026):** `ManagedMediaSource=true`,
`MediaSource=false`, `WebKitMediaSource=false`; MMS поддерживает
`video/mp4; codecs="avc1.42E01E"`. dash.js 5.3 инициализировал удалённый MPD, видео
сыграло (`metadata 634.57s`, `canplay`, `playing`) и перемотка на 133 с сработала.
Спайк W9 положительный: MMS в WKWebView рабочий, остаётся проверить AirPlay/фон и
Aksor-манифест.

**Оценка:** спайк 2–3 дня; реализация 3–5 дней, если MMS работает.

---

### W10. Свой HTTP-слой и прокси — P2

**Зачем.** `CapacitorHttp` использует `URLSession.shared`, куда нельзя подсунуть прокси.
Настройка прокси в приложении сохраняется, но не применяется. Заодно свой слой даст
стриминг ответов, общий cookie jar и точный контроль редиректов.

**Что сделать.**

1. Swift-плагин `HibikiNet` (аналог Android):
   - `request({ url, method, headers, body, followRedirects, timeoutMs })` →
     `{ status, url, headers, body }`;
   - `setProxy({ proxy })` — `connectionProxyDictionary` для HTTP/HTTPS/SOCKS;
   - опционально `stream`/`fetchToFile` для скачиваний;
   - cookie jar: `HTTPCookieStorage.shared` (общий с URLSession, не с WKWebView).
2. `src/platform/ios/http.ts` — заменить `CapacitorHttp` на плагин, оставив web-fallback.
3. `src/platform/ios/bootstrap.ts` — применять `networkConfig.proxy` при старте и
   изменении, как Android (`HibikiNet.setProxy`).
4. Проверить HTTP- и SOCKS-прокси, авторизацию, `Referer`, `Cookie`, редиректы.
5. Убедиться, что прокси не ломает OAuth и стриминг видео (медиа грузит WKWebView
   напрямую, прокси к нему не применяется — это ограничение, задокументировать).

**Готово, когда:** прокси из настроек реально применяется к API-запросам, источники
работают через него, без прокси ничего не сломалось.

**Оценка:** 5–8 дней.
**Риски:** SOCKS с логином/паролем; ATS; прокси не покрывает медиа; `URLSession.shared`
и CapacitorHttp могут конфликтовать, если оба живы.

---

### W11. Обновление приложения и распространение — P2

**Зачем.** Сейчас `openExternal` не работает, `appInstaller` нет, обновление сводится
к «скачай IPA руками». Самоустановка на iOS невозможна, но можно сделать нормальный
путь.

**Что сделать.**

1. После W2 `openExternal` начнёт открывать release page — проверить `checkForUpdate`.
2. Добавить в CI генерацию AltStore/SideStore source JSON:
   - `appcast` с версией, датой, размером, `minOSVersion`, URL на IPA;
   - IPA как GitHub Release asset (не в git);
   - пользователь один раз добавляет источник в AltStore/SideStore.
3. В приложении: если обновление есть, показать «Открыть страницу релиза» и
   «Как обновить» (3uTools / AltStore).
4. Не пытаться вызвать `itms-services` — без подписи и манифеста это не работает.

**Готово, когда:** кнопка обновления ведёт на релиз/AltStore, версия и заметки
показываются, нет ложного «установить».

**Оценка:** 1–2 дня.
**Риски:** бесплатная подпись всё равно 7 дней; AltStore требует AltServer/SideStore;
App Store не рассматриваем.

---

### W12. Источники вместо APK — P4

**Зачем.** Aniyomi-расширения — Android DEX, на iOS их не запустить. Но контент нужен.

**Вариант A. JS-порты встроенных источников.**

- `BuiltInSource` (`src/core/builtin/types.ts`) уже умеет search/latest/getById/
  playbackGroups/playerLinks.
- AniLibria: публичный API, HLS, самый очевидный кандидат. 3–7 дней.
- Дальше по одному: популярные источники, у которых есть HTTP API, а не только scraping.
- Плюс: работает без ПК, нативно для iOS.
- Минус: каждый источник — отдельная поддержка; APK-экосистема не покрывается.

**Вариант B. Remote extension host.**

- Десктоп запускает `ExtensionRuntime` и установленные APK-расширения;
- отдаёт JSON-RPC по LAN (можно переиспользовать W6-транспорт);
- на iOS `ApkSourcesPort` проксирует `list/call`;
- UI видит их как `apk:`-источники.
- Плюс: весь каталог Aniyomi, пока ПК включён.
- Минус: 2–4 недели, зависимость от ПК, безопасность (токен, только LAN).

**Вариант C. JVM/ART на iOS** — невозможен.

**Готово (A):** AniLibria появляется в источниках, поиск/тайтл/серии/плеер работают.
**Готово (B):** установленное на ПК расширение ищется с телефона, играет через
существующий резолвер.

**Оценка:** A — 3–7 дней на источник; B — 15–30 дней.
**Риски:** сайты меняются; ToS; удалённый хост требует постоянного ПК.

---

### W13. Capability-флаги и полировка — P2

**Зачем.** Сейчас UI местами узнаёт о платформе по `isMobile`/`hibiki.platform`.
После появления новых возможностей нужно честно скрывать то, чего нет.

**Что сделать.**

1. Расширить `Capabilities` (`src/platform/types.ts`) флагами:
   `downloads`, `sync`, `pip`, `backgroundAudio`, `localNotifications`,
   `inAppBrowser`, `externalLinks`, `proxy`.
2. Заполнить их в iOS/Android/Electron.
3. Заменить проверки платформы в UI на capability, где это возможно.
4. Скрыть на iOS: Discord, управление окном, зум, HW-accel, «папка логов»,
   обновление-установку.
5. Показать понятные заглушки вместо кнопок, которые падают.
6. Починить экспорт лога на iOS: файл в `Directory.Cache` + `@capacitor/share`
   вместо `<a download>` (см. ближайшие шаги, билд 4.1.2).
7. Обновить `BUILD_REPORT.md` после каждого этапа.

**Готово, когда:** ни одна кнопка не ведёт в «ничего не произошло»; все ограничения
описаны в UI и в отчёте.

**Оценка:** 2–4 дня (распределить по этапам).

---

## 5. Этапы

| Этап | Направления | Длительность | Что появляется | Критерий выхода |
|---|---|---|---|---|
| **P0. Фундамент и спайки** | W0 + спайки W5, W8, W9 | 3–5 дней | Понятно, как собирать Swift и какие API реально работают | Плагин-проба работает на устройстве; есть решения по скачиваниям, плееру, DASH |
| **P1. Идентичность и навигация** | W1, W2, W3, W4 | 10–14 дней | Аккаунт YummyAnime, комментарии, синк с сайтом, Cloudflare, 3 трекера, deep links, внешние ссылки, ориентация, бэкап | Все пункты P1 проверены на iPhone; BUILD_REPORT обновлён |
| **P2. Офлайн и ПК** | W5, W6, W13 (часть) | 15–20 дней | Скачивания с офлайн-плеером, синхронизация с ПК, честные capability-флаги | Эпизод играет в авиарежиме; библиотека синхронизируется |
| **P3. Плеер и уведомления** | W8, W7, W9 | 10–20 дней | Настройки PiP/фона, AirPlay, локальные уведомления, DASH | PiP и фон работают; уведомление приходит; DASH либо играет, либо явно недоступен |
| **P4. Источники и распространение** | W12, W11, W10 | по мере | AniLibria/другие JS-источники или remote host, AltStore-канал, прокси | Новый источник играет; обновление объяснено; прокси работает |

Порядок можно менять: W10 (прокси) и W6 (синк) независимы; если прокси нужен раньше —
делать после P1.

**Статус P0 на 29.12.2026:** P0 закрыт. W0, W5, W8 и W9 подтверждены на устройстве
(W8 — PiP и звук при заблокированном экране). W5-реализация остаётся в P2,
W9-интеграция и полировка W8 — в P3. Следующий этап — P1.

---

## 6. Соответствие `BUILD_REPORT.md`

| Строка «Что НЕ будет работать» | Workstream | Вердикт |
|---|---|---|
| Aniyomi/APK-источники | W12 | Нативно невозможно; JS-порты или remote host |
| Вход в AniList / MyAnimeList / Shikimori | W2 | Реализуемо, 2–4 дня |
| Аккаунт YummyAnime, комментарии, синк | W1 | Реализуемо, 4–7 дней |
| Скачивание серий | W5 | Транспорт готов в 4.2.0; осталась проверка на устройстве |
| Синхронизация с компьютером | W6 | Реализуемо, 7–14 дней |
| Push-уведомления | W7 | Только локальные + фон; настоящий APNs — платный аккаунт + сервер |
| Picture-in-Picture | W8 | Работает через web-API; нативный AVPlayer не обязателен (P0) |
| Фоновый звук | W8 | Работает с `UIBackgroundModes: audio`, проверено на заблокированном экране (P0) |
| Ориентация, immersive, keep-awake | W3 | Реализуемо, 1–2 дня |
| Встроенный браузер / Cloudflare | W1 | Реализуемо, 4–7 дней |
| Deep links `hibiki://` | W2 | Реализуемо, 1–2 дня |
| Обновление приложения изнутри | W11 | Самоустановка невозможна; release page/AltStore |
| Прокси из настроек | W10 | Реализуемо, 5–8 дней |
| Бэкап/восстановление | W4 | Реализуемо, 2–3 дня |
| Баннер профиля | W13 | Косметика; источник не отдаёт `bannerUrl` |
| Discord RPC, окно, зум, HW-accel | — | Невозможно/не имеет смысла на iOS |
| DASH-потоки | W9 | MMS работает (P0); интегрировать в `dashSource.ts` |
| CVH, Sibnet, Alloha, «Плеер Yummy» | W12/W13 | CVH/Sibnet retired; Alloha/Yummy — новые резолверы, не «включение» |

---

## 7. План тестирования

### 7.1. Автоматически

На каждый PR/коммит в `ios`:

```bash
npm run typecheck
npm run lint
npm test
npm run test:main
```

Плюс iOS-workflow: `HIBIKI_MOBILE_TARGET=ios vite build -c vite.android.config.ts`,
`npx cap sync ios`, `xcodebuild` (unsigned IPA).

Для новых портов — контрактные тесты из `src/platform/contract/` (например,
`downloadTransfer.contract.ts`), если их можно прогнать в Node с фейковым сервером.
Для нативных адаптеров — unit-тесты TS-обёртки с моками плагина.

### 7.2. На устройстве, после каждого этапа

Базовый регресс:

1. Запуск, онбординг, каталог.
2. Поиск, тайтл, озвучка, серия Kodik, звук, перемотка, возврат.
3. Библиотека, история, прогресс; убить приложение, открыть — сохранилось.
4. Настройки источника, включение/выключение.
5. Экспорт лога — после 4.1.2; до этого лог копируется с экрана лаборатории.
6. Новая фича этапа (см. критерии направления).

### 7.3. Инструменты на Linux

- `idevicesyslog` — системный лог и краши.
- `ios-webkit-debug-proxy` + Chrome DevTools — WebView, сеть, консоль.
- 3uTools — установка, список приложений, базовый лог.
- Лог приложения: Settings → экспорт; если кнопка не работает — Web Inspector.

### 7.4. Матрица устройств

- Основное: iPhone SE 2, iOS 27.3.1.
- Минимум: iOS 16.4 (симулятор недоступен, поэтому хотя бы сборка и feature-detect).
- Если появится второе устройство — проверить 17.x и 18.x.

---

## 8. Релиз и подпись

1. Коммит в `ios`, пуш.
2. GitHub Actions → workflow `iOS` → артефакт `hibiki-ios-ipa`.
3. Скачать:
   ```bash
   gh run download <run-id> -n hibiki-ios-ipa -D dist-ios
   ```
4. Подписать в 3uTools (локальный anisette-мост, см. `PATCH.md`), установить.
5. На iPhone: Settings → General → VPN & Device Management → Developer App → Trust.
6. Проверить, что версия в приложении совпадает с ожидаемой.
7. Поставить напоминание на 6-й день: переподписать.

Правила:

- Один этап — один бамп версии (`4.1.0`, `4.2.0`, ...), иначе обновление и установка
  путаются.
- Не подписывать и не устанавливать две сборки с одинаковым номером.
- `PATCH.md`, сертификаты и Apple ID — только локально.
- После обновления 3uTools патч `libacmr` может слететь — проверить таблицу
  `0123456789ABCDEF` перед подписью.

---

## 9. Риски

| Риск | Вероятность | Влияние | Что делать |
|---|---|---|---|
| Нет Mac, нативный код вслепую | Высокая | Высокое | W0, официальные плагины, маленькие шаги, логи, `idevicesyslog` |
| Локальный плагин не подхватывается SPM | Средняя | Высокое | Спайк W0; запасной скрипт pbxproj |
| WKWebView-логин не проходит (капча/UA) | Средняя | Среднее | UA, `clearOrigin`, окно вместо headless, логи |
| OAuth-редирект не возвращается | Средняя | Среднее | ASWebAuthenticationSession, тест на каждом трекере |
| Офлайн-HLS не играет через кастомную схему | Низкая | Высокое | P0/W5 подтвердили MP4, TS и fMP4; остаётся проверка реальной серии |
| Фоновые задачи iOS не запускаются | Высокая | Среднее | Не обещать мгновенные пуши; проверять при открытии |
| PiP/фон не работают в web-плеере | Низкая | Среднее | P0 подтвердил оба; нативный AVPlayer остаётся запасным вариантом |
| MMS не работает в WKWebView | Средняя | Среднее | Спайк W9; HLS-фолбэк |
| Подпись истекает в середине этапа | Высокая | Низкое | Переподписывать перед длинными тестами |
| Сайт меняет API/вёрстку | Высокая | Среднее | Логи, быстрый релиз, резолверы в ядре |
| Публичный репозиторий и секреты | Низкая | Высокое | Никаких секретов в git; `PATCH.md` локально |

---

## 10. Решения и открытые вопросы

### Принято

- **D1.** Развиваем порты `Platform`, а не форкаем ядро.
- **D2.** Официальные плагины Capacitor приоритетнее собственного Swift.
- **D3.** Минимум iOS 16.4; новые API — через feature-detect.
- **D4.** `PATCH.md` и подпись — вне публичного репозитория.
- **D5.** Скачивания: сначала спайк A (без Swift), потом решение.
- **D6.** Синхронизация: сначала WebSocket, если автопоиск не критичен.
- **D7.** Плеер: спайк background/PiP в WKWebView проведён; результат — D8.
- **D8.** Web-плеер достаточен для PiP и фонового звука (подтверждено на устройстве).
  Нативный `AVPlayer` — только если не устроит AirPlay, кодеки или качество.

### Открыто

1. Нужна ли синхронизация с ПК, если десктопом не пользуешься?
2. Что важнее: офлайн-скачивания или PiP/фоновый звук?
3. Готов ли пользователь к платному Apple Developer ($99/год)? Это снимает 7-дневную
   подпись и открывает push/Associated Domains.
4. Есть ли доступ к Mac хотя бы на несколько дней? Это ускорит нативные работы и отладку.
5. Какие источники, кроме YummyAnime, реально нужны? От этого зависит W12-A.
6. Нужен ли прокси на iOS или это десктопная настройка?

---

## 11. Вне области работ

- Нативный запуск APK/DEX на iOS.
- Discord Rich Presence.
- Управление окном, зум, аппаратное ускорение.
- Автоматическая установка обновлений самим приложением.
- Настоящие APNs-пуши без платного аккаунта и сервера.
- App Store-дистрибуция и ревью.
- Обход DRM/платных защит.

---

## 12. Ближайшие шаги

- [ ] **W5: проверить 4.2.0 на устройстве.** Скачать Kodik-серию, убить приложение,
  включить авиарежим, воспроизвести, перемотать, поставить на паузу и продолжить,
  удалить — файлы должны исчезнуть.
- [ ] **4.2.1: экспорт лога на iOS.** Сейчас `logs.export()` делает Blob + `<a download>`,
  а WKWebView не открывает такой download как share sheet. Писать текст в
  `Directory.Cache` и отдавать файл через `@capacitor/share`
  (`UIActivityViewController`), затем проверить на устройстве. Это дешевле, чем
  просить пользователя копировать лог вручную.
- [x] W0: собрать плагин-пробу и проверить вызов на устройстве — `ping` и `info` работают.
- [x] W5-спайк: локальный `.ts`/`.m4s` через `convertFileSrc` и `.m3u8` — MP4, TS и fMP4 играют.
- [x] W8-спайк: `UIBackgroundModes: audio` + `AVAudioSession` + PiP — PiP и звук при заблокированном экране работают.
- [x] W9-спайк: `ManagedMediaSource` в WKWebView + dash.js — работает.
- [x] Записать результаты спайков в этот файл (раздел 13).
- [ ] Начать W2 (deep links) — самый дешёвый видимый эффект.
- [ ] Начать W1 (WKWebView) — самый большой эффект.

---

## 13. Журнал спайков

Заполняется по мере проверки. Формат: дата, что проверяли, результат, решение.

| Дата | Спайк | Результат | Решение |
|---|---|---|---|
| 29.12.2026 | W0: локальный Swift-плагин | `hibiki-probe` найден `cap sync`, попал в `Package.swift` и `packageClassList`; CI собрал 4.1.0; на устройстве `ping` вернул `pong`, `info` отдал модель, iOS 27.3.1 и `backgroundModes=["audio"]` | W0 закрыт |
| 29.12.2026 | W5: локальный HLS, повтор в 4.1.1 | MP4 и fMP4 после исправления `fetch` играют; TS играет в relative и absolute вариантах, seek `0.00-6.00` работает; причина первого падения была в лаборатории (`status 0` для media-расширений), не в AVFoundation | маршрут A подтверждён; делать загрузчик и локальный плейлист |
| 29.12.2026 | W8: фон и PiP, повтор в 4.1.1 | `AVAudioSession` `.playback/.moviePlayback` включается; PiP через `webkitSetPresentationMode` работает; звук продолжается при заблокированном экране | нативный AVPlayer не обязателен; W8 сводится к настройкам и AirPlay |
| 29.12.2026 | W9: MMS и dash.js | `ManagedMediaSource=true`, `MediaSource=false`, MMS поддерживает `avc1.42E01E`; dash.js 5.3 сыграл удалённый MPD и перемотал на 133 с | W9 делать через MMS |

---

## 14. Карта файлов

Что читать и менять по каждому направлению. Пути от корня репозитория.

| Путь | Зачем |
|---|---|
| `src/platform/types.ts` | контракты `Platform`, `BrowserPort`, `DownloadTransferPort`, `SyncTransportPort`, `ApkSourcesPort`, `Capabilities` |
| `src/platform/ios/index.ts` | сборка iOS-платформы; здесь подключаются новые порты |
| `src/platform/ios/bootstrap.ts` | `window.hibiki`, уведомления, бэкап, `device`, deep links |
| `src/platform/ios/http.ts` | `CapacitorHttp`; сюда придёт W10 |
| `src/platform/ios/files.ts` | файлы в `Directory.Data` |
| `src/platform/ios/downloads.ts` | `DownloadTransferPort`, `fileUrl` и плейлисты для iOS |
| `ios/plugins/hibiki-downloads/` | Swift-транспорт `URLSession`: open/pipe/cancel, append, progress |
| `src/platform/ios/db.ts` | `sql.js` и миграции |
| `src/core/extensions/runtime.ts` | `loginWeb`, вызовы источников |
| `src/core/extensions/cloudflare.ts` | `solveChallenge`, `openSite`, clearances |
| `src/core/tracking/oauth.ts` | `beginSignIn` / `completeSignIn` |
| `src/core/deepLink.ts` | разбор `hibiki://` |
| `src/core/api/downloads.ts` | HLS/MP4-загрузчик, resume, субтитры |
| `src/core/sync/protocol.ts` | формат сообщений, порты, pairing |
| `src/core/newEpisodes/` | проверка новых серий и колокольчик |
| `src/main/backup.ts` | формат бэкапа (десктоп) |
| `src/main/sync.ts` | TCP-сервер синхронизации (десктоп) |
| `src/shared/builtInSources.ts` | возможности YummyAnime и web-логин |
| `src/renderer/src/features/watch/localFileLink.ts` | локальный HLS-плейлист |
| `src/renderer/src/lib/hibiki.ts` | `downloadFileUrl`, `hibiki.platform` |
| `src/renderer/src/features/player/source/hlsSource.ts` | выбор нативного HLS на iOS |
| `src/renderer/src/features/player/source/dashSource.ts` | dash.js, будущий MMS |
| `ios/App/App/App.swift` | SwiftUI-вход, `.onOpenURL` уже проброшен в Capacitor |
| `ios/App/App/Info.plist` | scheme `hibiki`, ATS, будущие background modes |
| `ios/App/App/capacitor.config.json` | генерируется `cap sync`; список классов плагинов |
| `ios/App/CapApp-SPM/Package.swift` | генерируется `cap sync`; сюда попадают плагины |
| `.github/workflows/ios.yml` | сборка unsigned IPA и секреты трекеров |
| `ios/BUILD_REPORT.md` | текущее поведение и ограничения |

