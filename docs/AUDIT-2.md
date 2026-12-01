# Audyt 2: kod po PR #6 + „Podręcznik żeglarza” i „ABC kitesurfingu”

Źródła: podręcznik żeglarza PZŻ (`docs/podrecznik-zeglarza.pdf`) i „ABC kitesurfingu” PZŻ 2022
(`docs/abc-kite.pdf`); obie książki trzymamy lokalnie, poza repozytorium. Numery stron to numery
drukowane. Priorytety: **P0** to błąd psujący grę, **P1** realizm lub rozgrywka, **P2** dopracowanie.

## P0

- [x] **Porywy teleportują się.** `LocalWeather` przesuwa wzór szkwałów o `baseKnots·0,12·t`, gdzie
  `t` to czas epoki. Każda zmiana wiatru przeskakuje więc wzór o ~10⁶ j., a w `Noise2D` grozi
  przepełnienie `int`. Poprawka: przesunięcie całkowane w czasie (`+= v·dt`), zawijane modulo.
- [x] **Barometr po restarcie weather-service.** Model odtwarza się ze starym `createdAtMs`, więc
  ciśnienie startuje od wartości docelowej sprzed 30 min gry i HUD pokazuje setki hPa/h. Poprawka:
  przy pierwszym `update()` ciśnienie i fala dostają wartość równowagi, a trend liczy się dopiero
  od ≥ 10 min.
- [x] **Pętla wywrotek jachtu.** Po podniesieniu zerowany jest tylko `sailTrim`, a przechył gracza
  liczy się z `heelLoad`. Przy niezmienionych szotach łódź kładzie się co ok. 5 s, aż kadłub spadnie
  do 1 HP. Poprawka: zerować `heelLoad`; klient przy wywrotce luzuje szoty i podpowiada, co robić.
- [x] **Stateczność jachtu balastowego** (s. 12, 39). Slup wywraca się przy 50° i leży 4 s, choć
  jacht balastowy ma stateczność dodatnią do ~120°. Szkuner ma próg 60° przy przechyle obciętym do
  55°, więc wywrotka jest nieosiągalna. Poprawka: jednostki balastowe się nie wywracają; przechył
  nasyca się łagodnie, a powyżej ~35° łódź sama ostrzy (broach). Wywraca się tylko omega.

## P1: jachty (podręcznik)

- [x] **Przechył nie hamuje** (s. 35). Poprawka: `targetSpeed *= cos²(max(0, |heel| − 12°))`.
- [x] **Łopoczący żagiel przechyla łódź** (s. 34). Poprawka: `heelLoad` liczyć tylko z żagli, które pracują.
- [x] **Ster** (s. 38: optimum 35–45°, większe wychylenie mocno hamuje i wolno skręca). Poprawka:
  kara rośnie powyżej 45°, a boty wychylają ster najwyżej o 45°.
- [x] **Zwrot przez sztag zabija prędkość** (s. 47). Poprawka: łódź wytraca prędkość wolniej, niż ją zbiera.
- [x] **Brak zrównoważenia żaglowego** (s. 37–38). Poprawka: różnica ciągu grot/fok tworzy moment,
  który ostrzy albo odpada.
- [x] **Wiatr pozorny w przechyle i trymie** (s. 31, 35): przechył (gracze i boty) i trym żagli w kliencie; nazwa
  kursu i polar liczone dalej od wiatru rzeczywistego.
- [x] **Kąt martwy** (s. 32) jako jedna wartość na jednostkę, wspólna dla polara, helmu, HUD i botów.

## P1: pogoda i nawigacja

- [x] **Tendencja ciśnienia** (s. 141, 144): progi HUD w skali gry albo mniejsze amplitudy.
- [x] **Etykiety a skala Beauforta** (s. 145): „Bezwietrznie” to 2–3°B, a „Sztorm” 7°B. Zrobione:
  „Sztorm” ma teraz prawdziwe 8°B (14,5 kn gry, ok. 36 kn), a reżim CALM nazywa się „Słaby wiatr”.
- [x] **Fronty** (s. 134–137): ciepły to Ci → Cs → As → Ns i opad ciągły, przelotne opady to Cb;
  cirrusy zapowiadają front.
- [x] **Napływ do Cb** (s. 138; kite s. 39): przed nadejściem chmury wiatr wieje w jej stronę.
- [x] **Dobowy cykl termiki** (s. 130).
- [x] **Cień wiatrowy skalowany wysokością przeszkody** (kite s. 50: 8–20×H); mierzeja nie zasłania laguny.
- [x] **Venturi tylko między wysokimi przeszkodami** (kite s. 49).
- [x] **Oznakowanie szlaków** (s. 53, 65–68): jeden system i jeden kierunek na szlak; dziś kolory
  zamieniają się w połowie trasy.
- [x] **Światła jednostek** (s. 81–85): burtowe, rufowe, masztowe, kotwiczne; w dzień kula kotwiczna.

## P1: kod (wydajność i rozgrywka)

- [x] **Snapshot urósł z ~330 do ~735 B na łódź.** Poprawka: pola desek, latawca i silnika tylko dla
  jednostek, których dotyczą (`@JsonInclude(NON_NULL)`), plus test budżetu rozmiaru.
- [x] **Kamera 3D ucieka w róg jeziora**, gdy latawiec spada. Poprawka: przy wygaszaniu celu kamera
  zostaje przy ostatniej pozycji.

## P2

- [x] **Wybrana jednostka ginie** po zmianie jeziora albo powrocie po rozłączeniu. Poprawka: serwer
  pamięta jednostkę per `boatId`.
- [x] **Bar latawca zamarza na plaży**, gdy wjedziesz na nią z wciśniętym Q/E. Poprawka: na plaży
  Q/E dalej sterują.
- [x] **Zmiana jednostki:** osobny limiter, bo dziś zużywa limit zmian jeziora; procent kadłuba
  przechodzi na nową jednostkę, bo dziś to darmowe leczenie.
- [x] **Dryf boczny** zależny od kursu (s. 34, 101).
- [x] **Zwrot przez rufę z luźnym grotem** (s. 47–48).
- [x] **Fale hamują zależnie od kursu** (s. 139).
- [x] **Boje zdrowia nie mogą być zielone**, bo mylą się ze znakiem bocznym (s. 65); pomarańczowe z krzyżem.
- [x] **Charakterystyki latarń** (s. 66): Fl/Fl(3)/Oc/Fl(4), w dzień nie świecą. Zrobione też: rytmiczne
  światła znaków bocznych nocą (Fl R/G 4s, 2D i 3D), światła jednostek w 2D, poprawione komentarze o burtach
  w modelach 3D (+Z = prawa burta). Zostaje: czarny stożek przy płynięciu na żaglach i silniku naraz (s. 84).
- [x] **Drobne:** ~~próg „WYWROTKA!” w HUD dla każdej jednostki osobno~~ (zrobione), ~~martwe stałe w
  `LakeWorld`~~ (zrobione), ~~niemonotoniczne `evaluateSail`~~ (zrobione).
- [x] **Testy:** NaN/Inf w nowych polach sterowania dla każdej jednostki i reset stanu przy zmianie
  jednostki (`InputSanityTest`), spec `ChaseCamera` (kamera zostaje przy upadłym latawcu).

## Deski (ABC kitesurfingu)

- [x] **P0: kurs w linii wiatru to pułapka.** Przy zerowej prędkości deska nie skręca (skręt zależy od
  prędkości, rake od napędu), a nie ma odpadania jak u jachtów. Poprawka: obrót w miejscu przy małej
  prędkości.
- [x] **P0: głęboka woda, pędnik lub latawiec w wodzie i za słaby wiatr = brak wyjścia** (s. 52, 54:
  bodydrag, selfrescue). Poprawka: pływanie wpław (W/S, A/D), flaga `swimming`, właściwe podpowiedzi.
- [x] **P1: latawiec spada przy każdym chwilowym spadku poniżej progu.** Poprawka: histereza (start
  od progu, utrzymanie od ok. 70% progu, wyżej łatwiej, s. 48) z kilkoma sekundami tolerancji.
- [x] **P1: G kładzie latawiec natychmiast z każdego miejsca okna** (s. 21: lądowanie z krawędzi).
  Poprawka: autopilot sprowadza go najpierw na krawędź.
- [x] **P1: autopilot przy barze wciągniętym w silnym wietrze wywraca co kilka sekund.** Poprawka:
  autopilot podnosi latawiec przy dużej mocy; podpowiedź o wywrotce musi wygrywać z „startuje z wody”.
- [x] **P2: wiatr pozorny w KiteFlight:** jednostki prędkości i wiatru są pomieszane; przesunięcie
  nie jest zerowane na plaży ani w wodzie.
- [x] **P2: moc w HUD i cel autopilota ignorują przesunięcie okna i gradient.**
- [x] **P2: kierunku przekierowania przy lądowaniu nie da się wybrać** (podpowiedź do poprawy albo Q/E w locie).
- [x] **P2: drobne:** martwy `el=10` przy ponownym starcie, `kiteHeading=0` po lądowaniu, zaokrąglanie
  progu wiatru w podpowiedzi.
