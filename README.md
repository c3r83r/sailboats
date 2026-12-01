# Sailboats

Sailboats to aplikacja fullstack pokazująca symulację żeglugi wieloosobowej w czasie rzeczywistym.
Projekt jest przygotowany jako portfolio na rozmowę Fullstack Developer (Java + Angular).

## Zrzuty ekranu

| Widok 2D: teren, miasteczka, szlaki z bojami IALA, latarnie, prognoza | Widok 3D |
|---|---|
| ![Widok 2D](docs/screenshots/game-2d.jpg) | ![Widok 3D](docs/screenshots/game-3d.jpg) |
| **Nowy akwen: pogoda zmienna lub stała** | **Stała burza: ostrzeżenie, prognoza, refowanie** |
| ![Tworzenie akwenu](docs/screenshots/create-lake-weather.jpg) | ![Burza 3D](docs/screenshots/storm-3d.jpg) |
| **Mgła w 2D: czysta strefa wokół gracza** | **Mgła w 3D** |
| ![Mgła 2D](docs/screenshots/fog-2d.jpg) | ![Mgła 3D](docs/screenshots/fog-3d.jpg) |

## Stack

- Backend: Java 21, Spring Boot 3.5, Spring WebSocket, Spring Data JPA, Liquibase, Lombok, JJWT
- Frontend: Angular 17, NgRx, RxJS, three.js (widok 3D), TailwindCSS
- Bazy: PostgreSQL (auth, fleet), MS SQL Server (telemetry — tylko lokalnie)
- Architektura: mikroserwisy, REST + WebSocket, edge Caddy z automatycznym HTTPS

## Struktura

- `backend/common-lib` — współdzielone DTO i limiter żądań (token bucket)
- `backend/auth-service` — rejestracja, logowanie, JWT + rotowane refresh tokeny (PostgreSQL)
- `backend/simulation-service` — fizyka, teren i porty (generator świata), boty i akweny w pamięci,
  WebSocket 20 Hz (bez bazy)
- `backend/weather-service` — pogoda akwenów: reżimy, fronty, barometr, chmury, pioruny, stan morza,
  prognozy z ansamblu (bez bazy)
- `backend/fleet-service` — przykład REST + JPA na PostgreSQL (**tylko lokalnie**, nie jest wdrażany)
- `backend/telemetry-service` — przykład REST + JPA na MS SQL (**tylko lokalnie**, nie jest wdrażany)
- `frontend/sailboats-ui` — klient Angular + NgRx (widok 2D canvas i 3D three.js)
- `docs/` — [audyt](docs/AUDIT.md) i [plan rozwoju świata i pogody](docs/PLAN-WORLD-WEATHER.md)

## Uruchomienie lokalne

Wymagania: JDK 21, Maven 3.9, Node 22, Docker.

1. Baza danych: `docker compose up -d postgres`
   (MS SQL tylko dla telemetry: `docker compose up -d mssql mssql-init`)
2. Backend (z katalogu `backend`):
   - `mvn clean install`
   - `mvn -pl auth-service spring-boot:run`, `mvn -pl weather-service spring-boot:run`
     oraz `mvn -pl simulation-service spring-boot:run`
3. Frontend (z katalogu `frontend/sailboats-ui`):
   - `npm install`
   - `npm start` → http://localhost:4200

Testy: `mvn verify` (backend) i `npm test` (frontend). To samo uruchamia CI
(`.github/workflows/ci.yml`) razem z buildem obrazów produkcyjnych.

## Punkty API i WebSocket

- Auth API: `/api/auth/register`, `/login`, `/refresh`, `/logout`, `/me`, `/public/stats` (port 8084)
- Simulation WS: `/ws/simulation?token=<JWT>` (port 8083)
- Simulation stats: `/api/simulation/public/stats` (port 8083)

## Co demonstruje projekt

- Architektura mikroserwisowa i separacja odpowiedzialności
- Programowanie czasu rzeczywistego: WebSocket z nieblokującą wysyłką, RxJS, NgRx
- Bezpieczeństwo: JWT, rotacja refresh tokenów z wykrywaniem ponownego użycia, limity żądań, CSP
- Trwałość danych z JPA i Liquibase na dwóch silnikach SQL
- Fizyka ruchu jednostek (wiatr, polara prędkości, ster, żagle, przechył, kolizje) i proste AI botów

## Wdrożenie produkcyjne (VPS + Docker Compose)

Cały stack uruchamia się przez `docker-compose.prod.yml`. Edge Caddy serwuje frontend, proxuje API
i WebSocket oraz **sam pobiera i odnawia certyfikat TLS z Let's Encrypt**.

```
Internet ──443/80──> edge (Caddy: SPA + reverse proxy + TLS + nagłówki bezpieczeństwa)
                       ├── /ws/*                    -> simulation-service:8083 (WebSocket)
                       ├── /api/auth/*              -> auth-service:8084
                       ├── /api/simulation/public/* -> simulation-service:8083
                       ├── /api/weather/public/*    -> weather-service:8085
                       └── /*                       -> statyczny Angular (SPA)
                     simulation-service ──1 Hz──> weather-service  [tylko sieć wewnętrzna]
                     postgres:5432 (sailboats_auth)  [tylko sieć wewnętrzna]
                     db-backup (codzienny pg_dump -> ./backups)
```

Budżet pamięci (VPS 2 vCPU / 4 GB): postgres 512 MB, auth 512 MB, simulation 768 MB, weather 384 MB,
edge 256 MB, backup 128 MB — razem ok. 2,6 GB, reszta zostaje dla systemu i budowania obrazów
(plus 2 GB swap z `vps-setup.sh`).

### 1. Przygotowanie serwera (jednorazowo)

1. Rekord DNS `A` domeny (np. `sailboats.com.pl`) musi wskazywać na IP VPS **przed** pierwszym startem.
2. Na VPS (Ubuntu 22.04/24.04) jako root:
   ```bash
   git clone https://github.com/c3r83r/sailboats.git /opt/sailboats
   cd /opt/sailboats
   sudo bash ./scripts/vps-setup.sh   # Docker z oficjalnego repo, firewall (22/80/443), swap 2 GB,
                                      # auto-aktualizacje, użytkownik `deploy` dla GitHub Actions
   ```

### 2. Konfiguracja

```bash
cp .env.example .env
nano .env
```

Ustaw co najmniej:
- `SITE_ADDRESS` — domena, `ACME_EMAIL` — email do Let's Encrypt
- `APP_JWT_SECRET` — `openssl rand -base64 48`
- `POSTGRES_PASSWORD` — `openssl rand -hex 24`

Plik `.env` nie trafia do gita.

### 3. Automatyczny deploy (GitHub Actions)

Każdy push do `main` (czyli każdy zmergowany PR) sam trafia na serwer:

```
push do main ──> testy backend + frontend ──> 4 obrazy -> ghcr.io/c3r83r/sailboats-*:<sha>, :latest
             ──> SSH deploy@VPS "<sha>" ──> git checkout <sha> + docker compose pull + up -d
             ──> smoke test: https://sailboats.com.pl/ i /api/simulation/public/stats
```

- Serwer niczego nie kompiluje: tylko pobiera gotowe obrazy (deploy trwa ok. minuty).
- Klucz SSH z sekretów repo jest w `~deploy/.ssh/authorized_keys` przypięty do
  `command="/usr/local/bin/sailboats-deploy"` ([scripts/deploy-gate.sh](scripts/deploy-gate.sh)):
  przyjmuje wyłącznie SHA commita z `origin/main`, niezależnie od tego, o co prosi klient.
- Ponowny deploy bez zmian w kodzie: Actions → CI / CD → *Run workflow* na `main`.
- Wycofanie wersji: `git revert` i merge do `main` (obrazy każdego commita zostają w ghcr.io).

Sekrety repozytorium (Settings → Secrets and variables → Actions):

| Sekret | Zawartość |
|---|---|
| `VPS_HOST` | IP serwera |
| `VPS_SSH_KEY` | prywatny klucz `deploy` (ed25519, bez hasła) |
| `VPS_KNOWN_HOSTS` | `ssh-keyscan -t ed25519 <IP>` — odcisk sprawdzony w konsoli VPS |

Pakiety `sailboats-*` w ghcr.io powinny być publiczne (Package settings → Change visibility):
publiczne nie liczą się do limitu 500 MB darmowego miejsca na prywatne pakiety.

### 4. Ręczny start (awaryjnie)

```bash
./scripts/deploy.sh --image-tag <sha>  # pobranie obrazów z ghcr.io dla danego commita
./scripts/deploy.sh                    # checkout origin/main + build na VPS (obraz po obrazie)
./scripts/deploy.sh --no-pull          # build bieżącej wersji na VPS
```

Po starcie aplikacja działa pod `https://<domena>`. Frontend sam wyznacza adres WebSocket z origin
(`wss://<domena>/ws/simulation`), więc zmiana domeny nie wymaga przebudowy.

Gracze nie muszą odświeżać strony po deployu: klient sam łączy się ponownie, a boty i akwen
tworzą się od nowa, bo stan gry żyje w pamięci.

### Logi, kopie zapasowe, przywracanie

- Logi: `docker compose -f docker-compose.prod.yml logs -f simulation-service`.
  Logi są rotowane (5 × 10 MB na usługę).
- Kopie: usługa `db-backup` codziennie zapisuje `./backups/sailboats_auth-<data>.dump` i usuwa
  starsze niż `BACKUP_KEEP_DAYS`. Kopiuj je także poza serwer, np.
  `rsync -a user@vps:/opt/sailboats/backups/ ./sailboats-backups/`.
- Przywracanie:
  ```bash
  docker compose -f docker-compose.prod.yml exec -T postgres \
    pg_restore -U sailboats -d sailboats_auth --clean --if-exists < backups/sailboats_auth-YYYYMMDD-HHMMSS.dump
  ```

## Roadmapa

Aktualny plan rozwoju: [ROADMAP.md](ROADMAP.md) oraz [docs/PLAN-WORLD-WEATHER.md](docs/PLAN-WORLD-WEATHER.md).
