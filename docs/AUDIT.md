# Audyt Sailboats — lista do odhaczania

Data audytu: 2026-12-01. Gałąź z poprawkami: `fix/audit-p0-p2`.
Docelowy serwer: VPS seohost 2 vCPU / 4 GB RAM / 50 GB dysku.

Decyzje:
- fleet-service, telemetry-service i MS SQL zostają w repo (dev, portfolio), ale **nie są wdrażane**
  na VPS ani routowane przez Caddy. MS SQL sam potrzebuje ~2 GB RAM.
- Spring Boot 3.3.6 → 3.5.x (mała migracja). Spring Boot 4 i Angular 17 → 22 to osobne etapy (sekcja „Później”).

Legenda: `[x]` zrobione, `[ ]` do zrobienia, `[~]` częściowo / świadomie odłożone (z opisem).

## P0 — blokery

- [x] **P0-1** `backend/Dockerfile` nie kopiuje `auth-service`, więc build obrazów backendu pada
  (`Child module ... auth-service ... does not exist`).
- [x] **P0-2** Broadcast WS blokuje wątek symulacji. Jeden wolny klient zamraża wszystkie akweny
  (Tomcat blokuje `send` do ~20 s), a `scheduleAtFixedRate` potem nadrabia ticki seriami.
  Do tego `catch (IOException)` stoi poza pętlą, więc pozostałe sesje gubią klatkę.

## P1 — przed publicznym startem

- [x] **P1-1** Frontend nie łączy się ponownie po zerwaniu WS (deploy, restart, sieć).
  Gracz zostaje w trybie OFFLINE do F5.
- [x] **P1-2** Publiczne endpointy fleet-service (i telemetry) bez uwierzytelnienia: zapis do bazy
  bez auth, `findAll` bez paginacji.
- [x] **P1-3** Brak limitów: login/register (BCrypt 12, czyli CPU i brute force), częstotliwość
  wiadomości WS (`createLake` w pętli), liczba połączeń WS na konto, rozmiar wiadomości.
- [x] **P1-4** JVM w kontenerach: `MaxRAMPercentage=75` bez limitów pamięci. Każda JVM widzi cały
  host, więc grozi OOM na 4 GB.
- [x] **P1-5** Strzałki w komponentach 2D/3D działają także w polach tekstowych (ekran logowania).
  Kamera 2D gubi łódkę po zalogowaniu, a powrót jest tylko przez dwuklik.
- [x] **P1-6** Wyciek pamięci GPU w 3D: geometrie i materiały łódek oraz boi są zwalniane dopiero
  przy zniszczeniu komponentu.

## P2 — backend

- [x] **P2-B1** Zapytania do bazy w wątku symulacji (`listLakeSummaries`: N+1 pod lockiem
  dołączeń). Rozwiązanie: rejestr akwenów w pamięci (U-2).
- [x] **P2-B2** Wyścig o pojemność akwenu: commit `@Transactional` następuje po wyjściu
  z `synchronized`.
- [x] **P2-B3** Wyścig reconnect vs. usuwanie po czasie łaski tworzy „łódkę-ducha”.
- [x] **P2-B4** Zmiana akwenu w jednej karcie zamraża drugą kartę na starym akwenie.
- [x] **P2-B5** Rozjazd sterowania po respawnie i wywrotce: serwer zeruje `anchored`/`sailTrim`,
  a klient wysyła stery tylko przy zmianie.
- [x] **P2-B6** Rozmiar i koszt snapshotu: lista akwenów w każdej wiadomości 20 Hz, serializacja
  per sesja, pełna precyzja double.
- [x] **P2-B7** `fire()` z wątku WS czyta i zapisuje stan łódki bez synchronizacji
  (cooldown check-then-set).
- [x] **P2-B8** Wyścig przy rejestracji daje 500 zamiast 409. Brak `@Size` w fleet/telemetry daje
  500 przy długich polach.
- [x] **P2-B9** Tabela `refresh_tokens` nigdy nie jest czyszczona. Brak wykrywania ponownego użycia
  unieważnionego tokenu.
- [x] **P2-B10** Logi przez `System.err`/`printStackTrace` zamiast loggera.
- [x] **P2-B11** Spring Boot 3.3.6 jest poza wsparciem. Spring Security 6.3.5 jest podatny na
  CVE-2025-22228 (BCrypt > 72 bajty). Limit hasła trzeba ustawić na 72 bajty.
- [x] **P2-B12** Brak CI, Docker buduje z `-DskipTests`, więc testy nigdzie się nie uruchamiają.
  Test simulation-service pada lokalnie na JDK 25 (Mockito/Byte Buddy).
- [x] **P2-B13** Logowanie nieistniejącego emaila jest szybsze niż złe hasło, co pozwala
  enumerować konta.

## P2 — infrastruktura i wdrożenie

- [x] **P2-I1** README: `apt install docker.io docker-compose-plugin` nie działa na czystym Ubuntu.
  Brak instrukcji firewall, aktualizacji i kopii zapasowych.
- [x] **P2-I2** Caddy bez nagłówków bezpieczeństwa (HSTS, CSP, nosniff, frame-ancestors,
  Referrer-Policy) i bez limitu rozmiaru żądania.
- [x] **P2-I3** Pusty `ACME_EMAIL` może uniemożliwić start Caddy (wymusić `:?`).
- [x] **P2-I4** Brak `server.forward-headers-strategy`: kontrola Origin dla WS i IP klienta za proxy
  zależą od ręcznej konfiguracji.
- [x] **P2-I5** Brak rotacji logów Dockera (dysk 50 GB).
- [x] **P2-I6** Brak kopii zapasowych Postgresa (tabela `users`).
- [x] **P2-I7** RODO: brak informacji o przetwarzaniu danych, fonty ładowane z Google.
- [~] **P2-I8** Brak resetu hasła i weryfikacji emaila. Wymaga dostawcy SMTP, więc przeniesione do
  „Później”.

## P2 — frontend

- [x] **P2-F1** Pętle RAF i interwał 40 ms w strefie Angulara powodują change detection
  ~100 razy/s. Getter `players` sortuje przy każdym przebiegu. Selektory zwracają nowe obiekty
  przy każdym snapshocie.
- [x] **P2-F2** three.js w paczce startowej mimo domyślnego widoku 2D (lazy load przez `@defer`).
- [x] **P2-F3** 3D: brak obsługi braku WebGL, brak `forceContextLoss()`, pętla RAF zamiera po
  wyjątku.
- [x] **P2-F4** 2D: brak interpolacji pozycji (szarpanie), wspólna `leewardHysteresis` dla
  wszystkich łódek, kamera free-look bez ograniczenia.
- [x] **P2-F5** Klawisze kamery „wiszą” po utracie fokusu (Alt+Tab).
- [x] **P2-F6** 3D nie pokazuje HP ani zatonięcia.
- [~] **P2-F7** Wydajność 3D: fale liczone na CPU co klatkę, ~10 `getObjectByName` na łódkę na
  klatkę, alokacje w pętli, brak limitu pikseli. W 2D wszystkie wyspy rysowane co klatkę,
  podwójny `draw()` przy ruchu myszą.
- [x] **P2-F8** Dotyk: brak `touch-action: none`/`pointercancel`. Brak reakcji na zmianę DPR.
- [x] **P2-F9** Wiele kart przeglądarki: równoległe `refresh()` mogą się wzajemnie unieważnić
  (rotacja tokenów).
- [x] **P2-F10** `npm test` (jest) nie ma konfiguracji, a cel `test` w angular.json wskazuje
  nieinstalowaną karmę.

## Uproszczenia

- [x] **U-1** Produkcja = auth + simulation + Postgres + Caddy. Redis usunięty z dev compose
  (nieużywany).
- [x] **U-2** simulation-service bez bazy danych: rejestr akwenów w pamięci zamiast
  JPA/Liquibase/`sailboats_simulation`.
- [x] **U-3** Broadcast: JSON serializowany raz na akwen, lista akwenów raz na sekundę, wysyłka
  asynchroniczna.
- [x] **U-4** Dockerfile bez ręcznej listy modułów (`COPY . .` + cache Mavena BuildKit).
- [x] **U-5** Martwy kod i zależności: MapStruct, `common-lib` w fleet/telemetry, `spring-cloud`
  BOM, `management.*` bez actuatora, `@Transactional` na `@PostConstruct`, nieużywane gettery
  `LakeWorld`, `start()` w AppComponent, martwe metody 2D (`drawBowWave`, `drawWindLabel`,
  `drawScoreboard`), `@Input heel` w 3D.
- [x] **U-6** `app.component.ts` (1882 linie): CSS do pliku, model steru i żagli do czystych
  funkcji z testami. Wspólne utilsy matematyczne dla 2D/3D/app.
- [x] **U-7** `scene-3d`: współdzielone geometrie łódek oraz podział na moduły z
  `update()`/`dispose()`.

## Później (osobne etapy)

- [ ] **L-1** Angular 17 → 22 (kolejne `ng update`) wraz z NgRx.
- [ ] **L-2** Spring Boot 3.5 → 4.x (Jackson 3, Spring Framework 7, modularne startery).
- [ ] **L-3** Reset hasła i weryfikacja emaila (wymaga SMTP).
- [~] **L-4** Świat i pogoda: patrz [PLAN-WORLD-WEATHER.md](PLAN-WORLD-WEATHER.md).

## Jak naprawiono (skrót)

- **P0-1 / U-4:** Dockerfile buduje `-pl $SERVICE -am` z całego reaktora (`COPY . .`) z cache Mavena (BuildKit), `exec java` (SIGTERM). CI buduje obrazy produkcyjne.
- **P0-2 / U-3:** `ClientConnection` wysyła asynchronicznie (JSR-356 async) z jedną ramką w locie. Nowsze klatki dla zatkanego klienta są pomijane, a po 5 s zatoru sesja jest zamykana. Wyjątki łapane per sesja. JSON liczony raz na akwen, lista akwenów co 1 s, liczby zaokrąglone do 3 miejsc. Po przestoju tick nie nadrabia serii ticków.
- **P1-1:** klient łączy się ponownie z rosnącym odstępem (1 s → 15 s, jitter) po odświeżeniu tokenu. 401 odsyła do logowania. Status „ŁĄCZENIE…”.
- **P1-2 / U-1:** fleet i telemetry poza `docker-compose.prod.yml` i Caddy (`/api/*` poza publicznymi trasami daje 404). W dev mają walidację `@Size` i GET ograniczony do 100 rekordów.
- **P1-3:**
  - auth: limity per IP (login 10/min, rejestracja 3/min, refresh 30/min, 429 z `Retry-After`);
  - WS: token bucket na sesję (40 msg/s), zmiany akwenu 1 na 3 s, max 3 połączenia na konto, ramka do 8 KB, zamykanie sesji bez ruchu po 120 s;
  - Caddy: limit ciała żądania 64 KB.
- **P1-4:** `mem_limit` na każdej usłudze, `MaxRAMPercentage=70`, `ExitOnOutOfMemoryError`, 2 GB swap (`scripts/vps-setup.sh`).
- **P2-B1/B2 / U-2:** simulation-service bez bazy. Rejestr akwenów w pamięci pod jednym lockiem, więc pojemność jest sprawdzana atomowo (test 40 równoległych dołączeń).
- **P2-B3/B4:** cykl życia połączeń pod jednym lockiem. Routing snapshotów zawsze według aktualnego przypisania łódki, więc wszystkie karty gracza podążają za zmianą akwenu.
- **P2-B5:** klient wysyła stery co 1 s (heartbeat) i resetuje je po respawnie.
- **P2-B7:** sterowanie i strzały z wątków WS trafiają do kolejki stosowanej w ticku; NaN/Infinity są odrzucane.
- **P2-B8/B9/B13:**
  - wyścig rejestracji daje 409;
  - tabela `refresh_tokens` jest czyszczona co 6 h;
  - ponowne użycie unieważnionego tokenu po 60 s unieważnia wszystkie sesje użytkownika;
  - logowanie nieistniejącego konta trwa tyle samo co złe hasło (porównanie z atrapą hasha).
- **P2-B11:** Spring Boot 3.5.16, JJWT 0.13, Lombok 1.18.48, limit hasła 72 bajty (front i back).
- **P2-B12:** `.github/workflows/ci.yml` (Maven verify na JDK 21, jest + build frontendu, build obrazów). Surefire ma `net.bytebuddy.experimental` dla JDK 22+.
- **P2-I1..I7:**
  - `scripts/vps-setup.sh`: Docker z oficjalnego repo, ufw, swap, auto-aktualizacje;
  - `scripts/deploy.sh`;
  - nagłówki bezpieczeństwa i CSP w Caddy (Angular bez inline `onload`), cache dla zasobów z hashem;
  - `ACME_EMAIL` wymagany;
  - `forward-headers-strategy: native`;
  - rotacja logów 5×10 MB;
  - codzienny `pg_dump` (usługa `db-backup`);
  - strona `/privacy`, fonty z `@fontsource` (bez Google).
- **P2-F2:** three.js ładowany przez `@defer`; paczka startowa 943 kB → 430 kB.
- **P2-F7 (częściowo):** współdzielone geometrie, culling, brak alokacji w pętli. Zostało scalanie geometrii kadłuba / InstancedMesh (~57 obiektów do narysowania na łódkę).
- **U-6:** `app.component.ts` 1882 → ~750 linii. CSS i szablon w osobnych plikach, model steru w `helm-model.ts` (testy jest), formularz logowania w `LoginComponent`, panel pogody w `WeatherPanelComponent`.

## Weryfikacja

- `mvn verify` (JDK 21): wszystkie moduły i testy zielone, w tym generator świata (3 rozmiary × 6 ziaren), model pogody (statystyka trafności prognoz, barometr przed sztormem), boty w sztormie bez wywrotki.
- `npm test` (jest) zielony, `ng build` (produkcja) przechodzi.
- **Docker (2026-12-01, lokalnie):** obrazy `docker-compose.prod.yml` budują się obraz po obrazie (auth 51 s z pobraniem zależności, kolejne ~10 s dzięki cache Mavena; edge 95 MB). Cały stack wystartował (HTTP na :18080, osobny projekt compose). Test przez edge: **24/24**:
  - SPA i trasy SPA;
  - CSP, nosniff, frame-deny, brak nagłówka `Server`, kompresja;
  - cache `immutable` dla JS i fontów z hashem, `no-cache` dla `index.html`;
  - fleet i `/internal` niedostępne z zewnątrz;
  - rejestracja (201), duplikat (409), refresh z ciasteczkiem i odrzucenie rotowanego tokenu, `/me`;
  - WebSocket przez Caddy ~19,4 Hz z mapą i pogodą, publiczne API pogody;
  - 413 dla zbyt dużego żądania, 429 przy zgadywaniu hasła.
- **Pozostałe obserwacje z testu Docker:**
  - pamięć w spoczynku ok. 680 MB, zero błędów w logach i zero restartów;
  - restart weather-service: symulacja przechodzi na pogodę zastępczą i sama wraca;
  - `docker stop` symulacji trwa 1 s (graceful);
  - zrzut bazy daje się odczytać `pg_restore`.
- **Błędy znalezione testem Docker i poprawione:**
  - Caddy nadpisywał `immutable` nagłówkiem `no-cache`, bo `header` bez matchera wykonuje się ostatni; teraz matchery są rozłączne;
  - pierwszy zrzut bazy powstawał przed migracją schematu; teraz pierwsza kopia jest 10 min po starcie.
- **Przeglądarka (headless Edge przez Playwright, przez Caddy):**
  - rejestracja, gra w 2D i 3D, utworzenie akwenu ze stałą burzą;
  - zrzuty w `docs/screenshots/`;
  - znaleziony i naprawiony błąd: 403 na rejestracji i odświeżaniu z przeglądarki, gdy edge nie stoi na porcie 80/443. Spring (`forward-headers-strategy: native`) przyjmował port 80 i uznawał własną domenę za obcą (CORS). Teraz jest `framework`, który uwzględnia `X-Forwarded-Host` z portem. Sprawdzone też, że obca domena dalej dostaje 403, a podrobiony `X-Forwarded-For` nie omija limitu logowań;
  - panel pogody nie mieścił się w bocznym pasku: poprawione.
- **Nie zweryfikowano:** test na prawdziwym GPU i telefonie (FPS), ponowne łączenie widziane przez gracza oraz certyfikat Let's Encrypt, który da się sprawdzić dopiero na VPS z domeną.
