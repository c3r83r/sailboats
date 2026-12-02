# Plan: świat (mapy, porty, szlaki) i pogoda

Cel: zamienić akwen z „wody z kilkoma wyspami” w żywy świat, w którym trzeba czytać pogodę:
- naturalne linie brzegowe z zatokami, cyplami i płyciznami;
- miasteczka i porty połączone oznakowanymi szlakami wodnymi;
- pogoda, która się zmienia i którą da się przewidzieć: chmury różnych typów, szkwały, burze
  z piorunami, sztormy, mgła, stan morza;
- mały model pogodowy na serwerze i sztuczne prognozy, które zwykle się sprawdzają, ale nie zawsze.

## Zasady architektury

1. **Serwer jest źródłem prawdy.** Teren, porty i szlaki liczy `simulation-service`, a atmosferę
   osobny `weather-service`. Oba robią to deterministycznie z ziarna akwenu (`seed`). Fizyka czyta
   te same pola, które widzi gracz, więc wiatr na ekranie to wiatr, który pcha łódkę.
2. **Ciężkie dane wysyłamy raz, zmienne rzadko.** Mapa idzie raz na akwen (jak dziś wyspy). Stan
   pogody idzie ~1 Hz. Wiatr łódek i pioruny idą w zwykłym snapshocie 20 Hz.
3. **Klient nie duplikuje fizyki.** Renderer dostaje gotowe wartości (np. lokalny wiatr każdej
   łódki), a nie kopię wzorów z serwera. To usuwa obecny dług: `windFieldFactor` jest dziś skopiowany
   z `LakeWorld` do widoku 2D.
4. **Czas gry płynie szybciej niż rzeczywisty:** 1 s realna = 6 s gry. Godzina gry trwa 10 minut,
   doba 4 godziny. W trakcie jednej sesji gracz zobaczy zmianę pogody, a w przyszłości porę dnia.

## Podział na serwisy

```
weather-service (8085, bez bazy)                 simulation-service (8083)
  ├─ oś czasu reżimów (Markow) + fronty    ◄─────  POST /internal/weather/batch  co 1 s
  ├─ barometr (wyprzedza pogodę o ~30 min)         (dzierżawa wszystkich akwenów: seed,
  ├─ komórki chmur, deszcz, pioruny                 rozmiar, wiatr dominujący, ustawienia)
  ├─ stan morza, temperatura, widoczność   ─────►  stan pogody + prognoza + pioruny
  └─ prognoza z ansamblu (12 członków)             LocalWeather: wiatr per łódka 20 Hz
GET /api/weather/public/lakes/{id}  (Caddy)          (szkwały + wypływ spod Cb + teren)
```

- Symulacja nigdy nie woła serwisu pogody w ticku: polling działa w osobnym wątku, a fizyka bierze
  ostatni stan.
- Gdy weather-service nie odpowiada, akweny działają na łagodnej pogodzie domyślnej.
- Po restarcie weather-service odtwarza tę samą oś czasu z ziarna i czasu utworzenia akwenu.
- Akwen, którego symulacja nie zgłasza przez 60 s, wygasa.

## Ustawienia pogody akwenu (wybierane przy tworzeniu)

- **Zmienna** z tempem:
  - `slow`: reżimy ok. 1,8× dłuższe, przewaga ładnej pogody;
  - `dynamic`: domyślne;
  - `very_dynamic`: reżimy ok. 2× krótsze, więcej szkwałów, burz i sztormów.
- **Stała:** jeden reżim na zawsze (`calm`, `fair`, `breezy`, `overcast`, `showers`,
  `thunderstorm`, `gale`, `fog`). Porywy, chmury i pioruny dalej żyją, a prognoza jest stała.
- Akweny tworzone automatycznie dostają pogodę zmienną w tempie `dynamic`.

## Jednostki

Fizyka liczy wiatr w „węzłach gry” (ładna pogoda ~6, sztorm ~13). HUD pokazuje węzły rzeczywiste
po przeskalowaniu ×2,5 (`WIND_DISPLAY_SCALE`) oraz stopnie Beauforta. Sztorm to wtedy ~32 kn
(7°B, w porywach 9°B), co pasuje do prędkości łódek (do ~10 kn).

## Kontrakt danych (serwer → klient)

### Mapa akwenu — raz na akwen (rozszerzenie obecnego `islands`)

```ts
interface WorldMap {
  seed: number;
  grid: { cols: number; rows: number; cell: number; heights: string }; // base64 Uint8: 0 głębia … 128 linia brzegu … 255 szczyt
  islands: Island[];       // poligony linii brzegowej (jak dziś; 2D + kolizje w kliencie)
  ports: Port[];
  waterways: Waterway[];
  landmarks: Landmark[];   // latarnie, wraki, …
}
interface Port { id: string; name: string; kind: 'village' | 'town'; x: number; y: number; // nabrzeże (na wodzie)
  landX: number; landY: number; facing: number; size: 1 | 2 | 3; seed: number }          // centrum miasteczka na lądzie
interface Waterway { id: string; from: string; to: string; points: Pt[]; marks: { x: number; y: number; side: 'port' | 'starboard' }[] }
interface Landmark { id: string; kind: 'lighthouse'; x: number; y: number }
```

Budynki, pomosty i dachy klient generuje sam z `Port.seed`. Payload zostaje mały, a układ jest
identyczny u wszystkich graczy.

### Pogoda — ~1 Hz (pole `weather` w snapshocie)

```ts
interface WeatherState {
  gameMinutes: number; timeOfDay: number;            // zegar gry, 0..24 h
  regime: 'calm' | 'fair' | 'breezy' | 'overcast' | 'showers' | 'thunderstorm' | 'gale' | 'fog';
  windDirection: number; windKnots: number; gustKnots: number;
  pressure: number; pressureTrend: number;           // hPa i hPa/h — barometr ostrzega przed burzą
  temperature: number; cloudCover: number; fog: number; visibility: number;
  waveHeight: number; wavePeriod: number;            // stan morza → amplituda fal 3D, opór łódek
  clouds: Cloud[];
  warnings: ('thunderstorm' | 'gale' | 'fog')[];
  sky?: string[];                                    // widoczne chmury, najważniejsza pierwsza
}
// Chmury konwekcyjne jako komórki; warstwy (stratus/altostratus/cirrus) jako pokrycie 0..1 w `layers`,
// razem z częścią rozbitą w komórki (`stratocumulus`, `cirrocumulus`).
interface Cloud { id: string; type: 'cumulus' | 'congestus' | 'cumulonimbus';
  x: number; y: number; r: number; base: number; top: number; vx: number; vy: number; rain: number; life: number }
```

### Zdarzenia i wiatr lokalny — w snapshocie 20 Hz

- `lightning?: { id, x, y, strength }[]` — tylko w ticku uderzenia; wszyscy widzą ten sam piorun.
- `BoatState.windDir`, `BoatState.windKnots` — prawdziwy wiatr w miejscu łódki (żagle, bandera,
  HUD gracza).

### Prognoza — przy zmianie (~co 10 s)

```ts
interface ForecastEntry { fromMinutes: number; toMinutes: number; regime: string; windDirection: number;
  windKnots: number; gustKnots: number; precipProbability: number; stormProbability: number; confidence: number }
```

## Model pogody („mały model pogodowy”)

1. **Reżimy synoptyczne (łańcuch Markowa).** Każdy akwen ma oś czasu segmentów (30–180 min gry):
   `calm → fair → breezy → overcast → showers → thunderstorm → gale …`, z prawdopodobieństwami
   przejść zależnymi od pory dnia. Burze częściej wypadają po południu, mgła rano.
   Każdy segment niesie:
   - wiatr bazowy (kierunek i siłę);
   - porywistość;
   - zachmurzenie;
   - szansę opadu i burzy;
   - ciśnienie docelowe.
2. **Fronty** (podręcznik s. 134–138).
   - Przejście do `overcast` to front ciepły: Ci → Cs → As → Ns. Cirrusy gęstnieją od ok. 90 min gry
     przed frontem, altostratus od ok. 45 min, potem nimbostratus z ciągłym opadem (cały akwen,
     bez komórek konwekcyjnych) i równym, mało porywistym wiatrem. Wiatr skręca w lewo, ciśnienie
     spada.
   - `showers` to przelotne opady z congestusów i Cb w chłodnej, niestabilnej masie, a nie front
     ciepły: wiatr skręca lekko w prawo (10–20°).
   - Wejście w `thunderstorm`/`gale` to front chłodny: wiatr skręca w prawo, wzmaga się
     gwałtownie, ciśnienie skacze. Niebo to Cb i szkwały, mało stratusa.
   - Wiatr wybrany przy tworzeniu akwenu zostaje wiatrem dominującym, wokół którego wszystko się
     waha.
   - Barometr wyprzedza pogodę o ok. 30 min gry. Fronty przechodzą w minutach gry, więc HUD ocenia
     tendencję w skali gry: „spada” od −5 hPa/h gry, „spada szybko” od −12 hPa/h gry (to jest
     sygnał sztormu, s. 143; poprzedza zwykle przelotne opady, burzę albo sztorm). Wzrost
     symetrycznie.
   - **Dobowy cykl termiki** (s. 130): w `calm`/`fair`/`breezy` wiatr rośnie od porannej ciszy do
     maksimum ok. 13–14, a wieczorem słabnie. W nocy i rano zostaje 75% wiatru reżimu, w szczycie do
     ok. 115%. Chmury (zachmurzenie, altostratus) osłabiają grzanie. Cykl jest w osi czasu, więc stan
     i prognoza go dzielą. Pogoda stała ma stały wiatr.
3. **Pole wiatru `windAt(x, y, t)`.** Składowe:
   - wiatr bazowy z reżimu;
   - szkwały jako ruchome, ciemniejsze plamy na wodzie (szum przestrzenno-czasowy niesiony
     z wiatrem; żeglarz widzi je zanim dotrą);
   - wypływ chłodnego powietrza spod cumulonimbusów (gust front, do 1,8 r, najsilniejszy przed
     chmurą);
   - napływ do Cb (s. 138; kite s. 39): przed nadchodzącą chmurą, między ok. 1,8 r a 4 r, wiatr
     słabnie i skręca w jej stronę, potem uderza gust front. Rosnący Cb tylko zasysa, zanikający
     tylko wypływa;
   - cień i dysza między wyspami (z terenu, nie z okręgów).
4. **Chmury jako komórki z cyklem życia** (wzrost, dojrzałość, zanik), dryfujące z wiatrem na
   wysokości (skręconym o ~20° w prawo):
   - cumulus przy ładnej pogodzie, tylko za dnia (s. 132–133): rośnie od ok. 9, szczyt ok. 14–15,
     znika do 20; noc w `calm`/`fair`/`breezy` jest bezchmurna, a `calm` (stabilny wyż, s. 138)
     nie ma chmur wcale;
   - congestus i cumulonimbus w `showers`/`thunderstorm`/`gale` (opad przelotny); Cb mają deszcz,
     pioruny i porywy;
   - stratus, altostratus i cirrus jako warstwy zależne od reżimu, ale pogoda ustalona nie ma
     żadnej warstwy: cirrusy niosą tylko zwiastuny frontu (pkt 2) albo leżą ukryte nad Ns i Cb;
   - zwiastun frontu chłodnego (i przelotnych opadów): cirrocumulusy od ok. 60 min, stratocumulusy
     od ok. 30 min (s. 136–137); mgła podnosi się w niski stratus, który w ok. 45 min rozpada się w
     stratocumulusy; zimą słabe słońce daje mało, płaskich cumulusów, `fair`/`breezy` mają szary
     pokład Sc pod inwersją, a `calm` jest bezchmurny i mroźny;
   - stan pogody niesie `layers` (pokrycie warstw oraz ich części w komórkach: `stratocumulus`,
     `cirrocumulus`) i `sky`: nazwy widocznych chmur, najważniejsza pierwsza, które panel pogody
     tłumaczy („Cirrusy — może zbliżać się ciepły front”). Klient rysuje tylko to, co przysłał
     serwer.
5. **Stan morza.** Wysokość fali dąży do równowagi zależnej od wiatru (~0,02·U², ze stałą czasu).
   Większa fala hamuje łódki i zwiększa przechył.
6. **Prognozy.** Serwer generuje oś czasu z wyprzedzeniem (np. 3 h gry). Prognoza to ta oś z
   zaburzeniem rosnącym z czasem: przesunięcie w czasie, błąd siły wiatru, prawdopodobieństwa
   zamiast pewników. Rzeczywista pogoda realizuje plan z własnym szumem, więc prognoza na 20 minut
   prawie zawsze się sprawdza, a na 2 godziny tylko „mniej więcej”.

## Generator świata

1. **Teren.** Mapa wysokości z szumu (fBm + domain warping) na siatce ok. 256×144. Ląd powyżej
   poziomu morza, płycizny tuż pod nim, maska wygaszająca przy brzegach akwenu (woda dookoła).
2. **Pole odległości od brzegu (SDF)** z transformaty odległości, liczone raz przy tworzeniu
   akwenu. Służy do:
   - kolizji z lądem (wypchnięcie po gradiencie);
   - omijania lądu przez boty;
   - trafień pocisków w ląd;
   - spawnu;
   - cienia wiatru (marsz kilku próbek pod wiatr).
3. **Linie brzegowe:** marching squares, potem uproszczenie Douglasa-Peuckera. Wynik to poligony
   `islands` dla klienta.
4. **Porty:** miejsca na brzegu większych wysp, które są osłonięte (wklęsłość zatoki), płaskie,
   z głęboką wodą przy nabrzeżu i oddalone od siebie. Nazwy generowane po polsku
   („Zatoka Mew”, „Wilcza Przystań”).
5. **Szlaki wodne:** A* po siatce wody z karą za bliskość lądu, potem wygładzenie. Oznakowanie
   IALA A (czerwone po lewej, zielone po prawej przy wejściu do portu), latarnie na cyplach. Boty
   na patrolu płyną szlakami.

## Etapy

Status (2026-12-01):
- **W0 backend:** gotowy (generator terenu, SDF, porty, szlaki, latarnie, fizyka na terenie).
- **W0/W3 frontend** (teren, miasteczka, boje, latarnie w 2D/3D): w realizacji.
- **W1 backend:** gotowy (`weather-service`, lokalny wiatr, refowanie botów, pioruny, fale).
- **W0/W3 frontend:** teren z heightmapy, miasteczka, keje, latarnie, boje IALA i szlaki w 2D/3D gotowe.
- **W1 frontend:** HUD pogody, prognozy i ostrzeżeń gotowy. Wybór pogody przy tworzeniu akwenu gotowy.
- **W2:** gotowy.
  - 2D: cienie chmur, deszcz, mgła, pioruny, pora dnia, okna i latarnie nocą.
  - 3D: niebo i słońce wg pory dnia, chmury (cumulus, congestus, cumulonimbus z kowadłem, warstwy stratus/altostratus/cirrus), deszcz, pioruny, mgła, fale ze stanu morza, okna domków nocą, bandery i żagle na lokalnym wietrze, poziomy jakości.
  - Pominięte na razie: cienie chmur w 3D, kręgi deszczu na wodzie, szkwały widoczne na wodzie w 2D.
- **W4 (część):** zakotwiczenie przy kei naprawia kadłub (~4 HP/s), po zatonięciu łódka wraca przy losowym porcie, pioruny uszkadzają łódki.
- **W0+ (mapy):**
  - Ląd jest łagodniejszy: wysokość podniesiona do potęgi 1,7, szczyty obniżone do 0,72, plaże przy brzegu.
  - Laguny: płytkie baseny za piaszczystą mierzeją z przesmykiem, 1–3 na akwen.
  - Dla jachtów jest osobne pole odległości „pod kil” (`keelSdf`), w którym płycizna laguny liczy się jak brzeg. Korzystają z niego kolizje, boty, spawny, porty i szlaki.
  - Deski startują w lagunie najbardziej otwartej na wiatr. Fale są tam o 85% mniejsze.

| Etap | Zakres | Backend | Frontend |
|---|---|---|---|
| **W0** | Generator terenu: heightmap, SDF, linie brzegowe, porty, szlaki, latarnie; fizyka na SDF | `world/*`, `LakeWorld` | 2D: nowe wyspy, porty, szlaki, boje IALA |
| **W1** | Model pogody: reżimy, fronty, pole wiatru, szkwały, chmury, deszcz, pioruny, stan morza, prognozy | `weather/*`, snapshot | HUD: panel pogody, barometr, prognoza, ostrzeżenia; 2D: cienie chmur, deszcz, szkwały, błyski |
| **W2** | Grafika 3D pogody: niebo i słońce, chmury wg typu, deszcz, pioruny, mgła, fale ze stanu morza | — | `render/sky`, `clouds`, `rain`, `lightning`, `water` |
| **W3** | Grafika 3D świata: teren z heightmapy (plaże, skały, roślinność), miasteczka, pomosty, latarnie ze światłem, boje szlaków | — | `render/terrain`, `town`, `marks` |
| **W4** | Rozgrywka: porty jako schronienie i miejsce napraw/respawnu, pioruny trafiające maszty, sztorm groźniejszy dla wywrotki, cykl dnia i nocy | `LakeWorld` | oświetlenie nocne, latarnie |
| **W5** | Wydajność: LOD, instancjonowanie, ustawienia jakości grafiki (niska/średnia/wysoka), pomiar FPS | — | `render/*` |

Kolejność: W0 i W1 (backend) idą razem, bo pogoda potrzebuje terenu do cieni wiatru. Równolegle
frontend robi HUD i 2D. Potem W2 i W3, czyli właściwy skok jakości grafiki 3D.

## Ryzyka i decyzje

- **Rozmiar snapshotu:** pogoda tylko ~1 Hz, mapa raz na akwen, liczby zaokrąglone (jak dziś).
- **CPU serwera (2 vCPU):** `windAt` liczone per łódka per tick (≤ 35 łódek na akwen), szum
  tablicowany, SDF i heightmapa raz na akwen. Budżet ticku: < 5 ms na duży akwen. Mierzone testem
  wydajności.
- **Słabsze GPU:** każdy efekt 3D ma przełącznik jakości. Deszcz i chmury przez instancing/sprite'y,
  bez ciężkich shaderów wolumetrycznych.
- **Kompatybilność:** pole `islands` zostaje, więc stary klient dalej działa w trakcie wdrażania
  etapów.
