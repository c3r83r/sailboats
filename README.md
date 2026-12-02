# Sailboats

Sailboats to aplikacja fullstack pokazująca symulację żeglugi wieloosobowej w czasie rzeczywistym.
Projekt jest przygotowany jako portfolio na rozmowę Fullstack Developer (Java + Angular).

## Zrzuty ekranu

| Widok 2D: teren, miasteczka, oznakowane szlaki, latarnie, prognoza | Widok 3D |
|---|---|
| ![Widok 2D](docs/screenshots/game-2d.jpg) | ![Widok 3D](docs/screenshots/game-3d.jpg) |
| **Nowy akwen: pogoda zmienna lub stała** | **Stała burza: ostrzeżenie, prognoza, refowanie** |
| ![Tworzenie akwenu](docs/screenshots/create-lake-weather.jpg) | ![Burza 3D](docs/screenshots/storm-3d.jpg) |
| **Mgła w 2D: czysta strefa wokół gracza** | **Mgła w 3D** |
| ![Mgła 2D](docs/screenshots/fog-2d.jpg) | ![Mgła 3D](docs/screenshots/fog-3d.jpg) |

**Pogoda nowego akwenu** jest zmienna (powolna, dynamiczna albo bardzo dynamiczna) albo stała. Zmienną
można zacząć od wybranej pogody, np. od huraganu, a potem zmienia się sama; bez wyboru akwen startuje
łagodnie. **Huragan** to 12°B: wiatr ok. 65 kn z porywami do ok. 90 kn, ulewa, słaba widoczność,
ciśnienie ok. 960 hPa i fale ponad 13 m. Na akwenie ze zmienną pogodą zdarza się rzadko, tylko ze
sztormu, i po kilku–kilkunastu minutach słabnie z powrotem do sztormu. Prognoza i ostrzeżenie
uprzedzają o nim z wyprzedzeniem, a barometr szybko spada.

**Kamera 3D** podąża za łodzią od rufy. Strzałki albo przeciąganie myszą z wciśniętym lewym przyciskiem
(na ekranie dotykowym palcem) obracają ją wokół łodzi i pochylają, kółko myszy przybliża i oddala,
a **C** wraca do widoku zza rufy.

## Jednostki

Jednostkę można zmienić w każdej chwili przyciskiem ⛵ w nagłówku. Wyjątek: 10 s po otrzymaniu
obrażeń zmiana jest zablokowana. Nowa jednostka startuje przy porcie z pełnym kadłubem.

| Jednostka | Charakter | Uzbrojenie |
|---|---|---|
| **Jacht** (slup) | uniwersalny, grot + fok | 2 działa na burtę |
| **Dwumasztowiec** (szkuner) | ciężki, wolno przyspiesza, najszybszy kadłub w mocnym wietrze, najwytrzymalszy | 3 działa na burtę |
| **Omega** | lekka i bardzo zwrotna, ślizg od ~16 kn, łatwo się wywraca | 1 lekkie działo na burtę |
| **Windsurfing** | ślizg od ~10 kn, bardzo szybki, kruchy | brak — boty nie zaczepiają |
| **Kitesurfing** | pływa od ~15 kn, najszybszy pod żaglem, świetnie na wiatr; w szkwale trzeba odpuścić moc | brak |
| **Skuter wodny** | sam silnik, bez żagli: wiatr mu niepotrzebny; najszybszy na płaskiej wodzie, na fali zwalnia, płytkie zanurzenie (wpływa do lagun), kruchy | brak |
| **Katamaran** (plażowy, 5 m) | lekki i zwrotny, dużo szybszy od jachtu, najszybszy w półwietrze (do 20 kn); w bryzie unosi kadłub, przeciążony się wywraca; zwrot przez sztag wolniejszy niż jednokadłubowcem; wpływa do lagun i ląduje na plaży; bez silnika | brak |
| **Katamaran luksusowy** (15 m) | wolniejszy od małego i słabo idzie na wiatr, ale prawie się nie przechyla i się nie wywraca; salon, flybridge, leżaki; dwa silniki stacjonarne (ok. 9 kn); nocą świecą okna i lampy | brak |
| **Trimaran oceaniczny** (Ultim, 32 × 23 m, maszt 35 m) | ogromny także w fizyce (kolizje, mielizny, port); na półwietrze dużo szybszy od wiatru (do 44 kn), ale długo się rozpędza i ciężko skręca; w bryzie unosi pływak; silnik do manewrów | brak |
| **Luksusowa motorówka** (19 m) | sam silnik: ciężka, ale mocna, rozpędza się stopniowo do ok. 54 kn (100 km/h), w ślizgu wielki kilwater; przy dużej prędkości skręca szerokim łukiem, na fali trochę zwalnia | brak |

Parametry fizyki (polary, ślizg, okno wiatru latawca, wytrzymałość, działa) są w
`backend/simulation-service/.../model/VesselClass.java`.

**Na motyla.** Na fordewindzie grot zasłania fok, który wtedy łopocze. Na motyla fok idzie na tangonie
na burtę przeciwną do grota i znów pracuje. Zawsze jest po przeciwnej burcie niż grot, także po zwrocie
przez rufę (tangon przechodzi na drugą burtę razem z bomem). Bom zostaje na swojej burcie jeszcze kilka
stopni „na żagiel”, zamiast przeskakiwać przy każdym ruchu steru. W trybie auto-trymu (**T**) motyl
stawia się sam, gdy grot zaczyna zasłaniać fok (ok. 162° od wiatru), a znika po zejściu z fordewindu.
Bez auto-trymu robisz to klawiszem **M**. Inni gracze widzą motyla tak samo. Zwrot przez rufę na motyla
przechodzi gładko: na pełnych kursach niezrównoważony grot nie trzyma już łodzi przed linią wiatru. Tuż
przed zwrotem (do ok. 4° od fordewindu) auto-trym wybiera trochę grot, jak żeglarz, więc bom przechodzi
pod kontrolą i nie ma niekontrolowanego zwrotu przez rufę.

**Duże żagle przednie** mają większe jednostki: jacht, dwumasztowiec, katamaran luksusowy i trimaran.
Stawia się je obok foka, kombinacją klawiszy: trzymasz **F** i naciskasz cyfrę. Ta sama kombinacja zrzuca
żagiel, a inna go wymienia (stary schodzi, nowy idzie w górę, ok. 2 s). Przy wciśniętym F cyfra nie
strzela z dział i nie rozwija foka. Na pulpicie są do tego też przyciski. Żagiel wybierasz ty, auto-trym
(**T**) tylko go trymuje. Bez auto-trymu **E/Q** trymują oba żagle przednie naraz. Fok i duży żagiel mogą
stać razem: razem dają tyle, ile większy z nich, nigdy więcej.

| Kombinacja | Żagiel | Kursy (od wiatru pozornego) | Napęd | Kto ma |
|---|---|---|---|---|
| **F+1** | Genua | ok. 38–150° | +6% | jacht, dwumasztowiec, katamaran luksusowy |
| **F+2** | Code zero | ok. 55–125° | +12% | dwumasztowiec, katamaran luksusowy, trimaran |
| **F+3** | Gennaker | ok. 95–168° | +18% | jacht, katamaran luksusowy, trimaran |
| **F+4** | Spinaker | ok. 120–180° | +24% | jacht, dwumasztowiec |

Duże żagle mocniej przechylają łódź. W silnym wietrze (genua i code zero ponad ok. 14–16 kn, spinaker
i gennaker ponad ok. 18–20 kn) jacht się kładzie i ostrzy, a trimaran podnosi pływak i może się wywrócić.
Poza swoim zakresem kursów żagiel się nie wypełnia, a serwer liczy dodatkowy napęd tylko tam, gdzie żagiel
naprawdę pracuje. Zaczepienia:
- genua idzie na foksztagu, a jej róg szotowy sięga daleko za maszt;
- code zero (grafitowy) i gennaker (czerwony) idą z topu masztu na koniec bukszprytu, szot prowadzi na
  rufę;
- spinaker (niebieski) ma róg halsowy na bomie spinakerowym po nawietrznej i wypycha się przed łodzią jak
  balon.

**Silnik zaburtowy** (jacht, szkuner, omega) służy do wejścia do portu albo do płynięcia w flaucie:
**O** opuszcza silnik do wody albo go podnosi (podniesienie go też gasi), **P** uruchamia albo gasi
opuszczony silnik, **R/V** przestawia manetkę o jedną pozycję w górę / w dół: cała wstecz – pół wstecz –
luz – pół – cała naprzód. Naprzód daje ok. 5 kn (szkuner ok. 4,8 kn, omega ok. 3,6 kn) i sumuje się
z żaglami. Pod silnikiem łódź trzyma kurs nawet prosto pod wiatr. Opuszczony, ale wyłączony silnik lekko
hamuje. **Wsteczny** (z luzu **V**) najpierw wyraźnie hamuje: jacht z pełnej prędkości staje w ok. 2 s,
zanim przepłynie własną długość (na luzie siłą rozpędu przepłynąłby ponad trzy razy więcej). Potem łódź
powoli się cofa: ok. 2 kn (szkuner ok. 1,8 kn, omega ok. 1,5 kn). Żagle nigdy nie pchają łodzi do tyłu:
gdy ciągną, a silnik pracuje wstecz, obie siły się sumują, więc łódź może stanąć albo dalej płynąć powoli
naprzód. Cofająca się łódź słucha steru słabiej i odwrotnie: rufa idzie w stronę wychylenia steru
(**D** w prawo, **A** w lewo), a dziób w przeciwną; bez ruchu ster nie działa.

**Skuter wodny** ma tylko silnik i kierownicę: **W** to gaz (trzymaj: manetka sama wraca na luz),
**S** hamuje, a potem włącza wsteczny, **A/D** skręca kierownicą. Skręca dyszą napędu, więc bez gazu
prawie nie reaguje na kierownicę, a przy pełnej prędkości bierze tylko szerokie łuki; w zakręcie
kładzie się do środka i traci prędkość. **K** rzuca małą kotwicę (dodanie gazu ją podnosi); na
kotwicy przy nabrzeżu naprawia się kadłub. Rozpędza się do ok. 26 kn. Jest lekki: staranowanie
jachtu szkodzi głównie skuterowi.

**Katamarany i trimaran** sterujesz jak jachtem (ster, grot, fok, **K** kotwica), ale nie przechylają się
jak jednokadłubowce: dopóki wszystkie kadłuby są w wodzie, stoją prawie płasko. Gdy płyną szybko w bryzie
(bajdewind, półwiatr), nawietrzny kadłub (na trimaranie pływak) unosi się nad wodę — mały katamaran od ok.
9–12 kn wiatru, trimaran już od ok. 7–9 kn. Panel pokazuje wtedy „KADŁUB / PŁYWAK W GÓRZE”, a na katamaranie
załoga wychodzi na trapez. Tak płyną najszybciej. Z szotami dobranymi do kursu wywrotka grozi dopiero w bardzo
mocnym wietrze (mały katamaran od ok. 29 kn w bajdewindzie, trimaran od ok. 33 kn). Szoty wybrane do oporu na
półwietrze przewracają oba już przy 20–22 kn, gdy przechył dojdzie do ok. 30° (katamaran) albo 16° (trimaran):
luzuj szoty. Niekontrolowany zwrot przez rufę na chwilę podrywa kadłub, ale wielokadłubowca nie wywraca.
Katamaran luksusowy unosi kadłub dopiero mocno dociśnięty (szoty wybrane w ponad 20 kn albo bajdewind w ok.
30 kn), tylko o kilka stopni, i się nie wywraca. Lekki katamaran w linii wiatru szybko traci prędkość, więc zwrot
przez sztag rób z rozpędem. Trimaran jest naprawdę wielki: wchodzi na mieliznę dziobem lub pływakiem (a nie
środkiem), cały mieści się w akwenie i wypływa z portu tam, gdzie się zmieści. Katamaran luksusowy i trimaran
mają **silniki stacjonarne**: nie ma czego opuszczać, **P** uruchamia je albo gasi, **R/V** przestawia manetkę.

**Luksusowa motorówka** ma tylko silniki: **W/S** przesuwa manetkę naprzód / wstecz, a manetka zostaje tam,
gdzie ją ustawisz (jacht trzyma prędkość), **X** daje luz, **A/D** to ster, **K** kotwica (manetka naprzód
ją podnosi). Rozpędza się mocno, ale stopniowo: ok. 15 s do pełnej prędkości ok. 54 kn (100 km/h), po drodze
wchodzi w ślizg. Wsteczny najpierw mocno hamuje, potem łódź powoli się cofa (ok. 5,6 kn), a ster działa
odwrotnie. Przy dużej prędkości skręca szerokim łukiem, na fali traci kilka procent prędkości. Jest ciężka:
staranowanie innej łodzi szkodzi przede wszystkim tamtej, a wjazd na brzeg przy pełnej prędkości mocno
uszkadza kadłub.

### Deski: windsurfing i kitesurfing

Deski nie mają steru, foka ani kotwicy. Zatrzymujesz się, kładąc pędnik albo latawiec na wodzie
(**G**) lub, na kajcie, trzymając latawiec w zenicie (**Z**). Na głębokiej wodzie deska dryfuje z wiatrem;
na płyciźnie stoisz na dnie i nic cię nie znosi. Z położonym pędnikiem lub latawcem możesz **chodzić**
po płyciźnie i po plaży (**W/S** krok, **A/D** obrót), np. żeby przejść w miejsce z lepszym wiatrem.
Deska, która wjedzie pod żaglem na plażę, zatrzymuje się na linii wody: zawodnik schodzi na płyciźnie
z pędnikiem w rękach i może po prostu obrócić deskę i odpłynąć. Żeby wyjść na piasek, połóż pędnik
(**G**) i idź. Na wzgórza za plażą wejść się nie da. Deski niosą rozpęd: po odpuszczeniu mocy jeszcze
chwilę suną.

Żagle i latawce są różnorodne: każdy zawodnik (gracz czy miejscowy) ma na stałe własny wzór w palecie
zbudowanej wokół swojego koloru, np. gradient, dwa kolory, ukośne pasy, chevrony, duży panel, promienie,
kontrastowy lik przedni (na latawcu krawędź natarcia), kropki albo falę. Wygląda tak samo w 2D i w 3D,
u każdego gracza.

| Klawisz | Windsurfing | Kitesurfing |
|---|---|---|
| **A/D** | pochylenie deski (skręt, w ślizgu dużo mocniejszy) | krawędź deski (skręt) |
| **W/S** | szot: dociągnij / luzuj | bar: więcej / mniej mocy (latawca nie da się refować, tylko depowerować) |
| **Q/E** | maszt do dziobu (odpadanie) / do rufy (ostrzenie): przesuwa środek ożaglowania | pociągnij lewą / prawą stronę baru: latawiec skręca w tę stronę i leci tam, gdzie ma krawędź natarcia; trzymane = pętla (kiteloop) |
| **G** | wyciągnij / połóż pędnik | postaw / połóż latawiec |
| **Z** | — | latawiec w zenit (postój) |
| **M** | — | switch (toeside, plecami do latawca) / z powrotem heelside |
| **Spacja** | wybicie z fali | trzymaj = posłanie latawca w zenit i skok, puść nisko = lądowanie |
| **T** | auto-szot | autopilot: parkuje latawiec na krawędzi okna po stronie, w którą płyniesz |

**Okno wiatrowe** latawca to ćwiartka kuli po zawietrznej zawodnika, o promieniu równym długości linek.
Wyznacza je **wiatr pozorny**: wiatr rzeczywisty minus prędkość deski (wektorowo). W jeździe okno
obraca się więc w stronę przeciwną do kierunku jazdy, tym bardziej, im szybciej płyniesz, np. o ok.
40° w pełnym ślizgu w poprzek wiatru.

Latawiec **leci tam, gdzie ma krawędź natarcia** (nos):
- **Bar:** pociągnięcie jednego końca skręca latawiec w tę stronę, tym szybciej, im szybciej leci.
  Trzymany bar robi z tego pętlę (kiteloop, ok. 1,5–2 s na pętlę). Pętla przez strefę mocy mocno
  szarpie i rozpędza deskę; krótkie szarpnięcie nie wywraca, długo za duża moc już tak.
- **Wyrównany bar:** latawiec leci prosto. Skierowany w górę dochodzi do zenitu, skierowany w wodę
  wpada do niej.
- **Prędkość:** przy krawędzi okna latawiec jest wolny, w głębi strefy mocy szybki.
- **Krawędź okna:** latawiec nie wyleci poza nią. Na krawędzi zatrzymuje się i obraca nos pod wiatr:
  tak się go **parkuje**, krawędzią natarcia poziomo, „ucho nad uchem”, a w zenicie skrzydłami
  poziomo. Krawędź, przy której parkuje, leży trochę w głębi okna, głębiej przy dociągniętym barze, więc
  zaparkowany latawiec ciągnie, nisko mocniej niż wysoko. W zenicie nie ciągnie.

**Autopilot** (**T**) prowadzi latawiec spokojnie: na krawędź, wzdłuż niej na wysokość jazdy, a przy
zmianie strony górą przez zenit. Latawiec spadnięty do wody leży tam, gdzie spadł, na długość linek.
Przy ponownym starcie przesuwa się po wodzie na krawędź okna i stamtąd wznosi.

Panel pokazuje okno widziane zza zawodnika: tarczę zegara, latawiec ze strzałką krawędzi natarcia,
miejsce, w którym zaparkuje go autopilot, i wychylenie baru. Opis jest wzorowany na „ABC
kitesurfingu” PZŻ (`docs/abc-kite.pdf`).

**Skoki** (`BoardJumps.java`), wzorowane na tym, jak się je robi naprawdę:

- **Kajt:** rozpędź się w poprzek wiatru, aż wskaźnik „Krawędź” urośnie, i wciśnij Spację. Latawiec
  szybko idzie na 12, a przy ~70° deska odbija się od wody. Trzymanie Spacji (latawiec w zenicie)
  daje zawis i powolne opadanie. Puść Spację ok. 2 m nad wodą: latawiec skręci w stronę jazdy i
  wylądujesz miękko, z prędkością. Gdy trzymasz do końca, wychodzi bezpieczne, ale wolne lądowanie
  „helikopter”. Za wczesne przekierowanie albo latawiec po złej stronie kończą się wywrotką.
- **Windsurfing:** w ślizgu wciśnij Spację, gdy wskaźnik „Fala” jest wysoko. Ściana fali działa jak
  rampa: im szybciej i bardziej stromo, tym wyżej, a płynąc pod fale masz do tego jej prędkość.
  Na płaskiej wodzie wychodzi tylko mały podskok. W locie Q pochyla maszt do przodu i opuszcza dziób,
  E podnosi go. Ląduj lekko na rufę; płasko tracisz prędkość, na dziób kończysz katapultą.

## Surfing i foilsurfing

Dwie klasy letnie: **Surfing** (deska surfingowa) i **Foilsurfing** (deska z hydroskrzydłem). Fizyka jest po stronie serwera (`Surfing.java`) i korzysta z prawdziwej fali jeziora (`SeaState`): ta sama powierzchnia, którą rysuje klient.

- **Wiosłowanie** (leżąc): `W` wiosłuje (do ok. 1,3 jedn./s), `A`/`D` skręcają. Fala, która dogania deskę, podnosi jej tył i wsuwa ją na swój przedni stok.
- **Łapanie fali**: wstań `Spacją`, gdy deska jest na przednim stoku (pasek „Okno wstania” w pulpicie) i płynie wzdłuż fali dość szybko (ok. 40% jej prędkości, mniej na stromym stoku). Za wcześnie albo za wolno: fala przechodzi pod deską i dalej wiosłujesz. Za późno na stromej, łamiącej się fali: wywrotka. Fale niższe niż ok. 0,4 m nie dają się złapać (pulpit pokazuje „FALA ZA MAŁA”).
- **Jazda** („NA FALI”): grawitacja ściąga deskę po stoku, do tego dochodzi ruch orbitalny wody. `A`/`D` to dolny skręt i cutback. Prosto w dół wyprzedzasz falę i kończysz zjazd, przez grzbiet tracisz falę, zbyt stromy zjazd (nurkowanie dziobem) to wywrotka: chwila w wodzie i znów wiosłujesz.
- **Foil**: po złapaniu fali, powyżej ok. 1,3 jedn./s skrzydło unosi deskę ok. 0,5 m nad wodę przy bardzo małym oporze. `Shift` pompuje (najlepiej co ok. 0,8 s) i pozwala lecieć między falami; za wolno (poniżej ok. 0,9 jedn./s) i foil siada na wodzie.
- **Spoty surfingowe**: każda mapa ma od jednego do kilku okrągłych raf (rafa, cypel, plaża; etykiety na mapie jak laguny). Nad rafą fala rośnie, piętrzy się i łamie się czysto wokół jej brzegu, więc nawet w umiarkowany dzień są tam czyste, ok. 1,5–3 m zestawy. Surfer startuje obok spotu, jeśli mapa go ma. Zima: deska to łyżwy windsurfingowe, foil to łyżwy z latawcem.

## Jednostki z foilem

W wyborze jednostki osobna grupa **Na foilu**: **Windsurfing z foilem**, **Kitesurfing z foilem**,
**Wingfoil**, **Moth** (wąska jednoosobowa łódka z grotem i małym fokiem), **Katamaran z foilem**
(jak Nacra 17 / F50) i **Trimaran z foilem** (Ultim). Pod deską albo kadłubami jest hydrofoil:
maszt (miecz, ster) zakończony skrzydłami. Fizyka jest wspólna dla wszystkich (`Foils.java`):

- **Start:** siła nośna foila rośnie z kwadratem prędkości. W wodzie foil tylko hamuje, coraz
  mniej, im bardziej odciąża kadłub, więc przy dość mocnym wietrze (albo z pompowaniem) jednostka
  sama się rozpędza i powyżej prędkości startu w ciągu sekundy–kilku wynurza się na swoją
  wysokość: deski ok. 0,6–0,7 m, Moth 1 m, katamaran 1,2 m, trimaran 2,5 m.
- **Lot:** opór spada, więc foil jest dużo szybszy od swojej zwykłej wersji i leci dalej przy
  wietrze, w którym nie dałby rady wystartować. Ląduje dopiero poniżej niższej prędkości
  (histereza) i dalej płynie w wodzie. Fale niższe niż prześwit przechodzą pod spodem (żadnego
  hamowania ani pchania przez fale), wyższe wciąż uderzają.
- **Błędy:** sterowanie lotem (stopy zawodnika, różdżka Motha, sterowanie foili na dużych
  łodziach) nadąża za prędkością z opóźnieniem. Nagły przyrost prędkości (podmuch, gwałtowne
  odpadnięcie, pętla latawcem, dziób za długo w górze) wynosi za wysoko i foil wyskakuje z wody:
  zawodnik spada z deski, Moth się wywraca, katamaran koziołkuje, a trimaran tylko wbija dziób
  (traci prędkość i trochę kadłuba). Za ostry skręt w locie zrywa przepływ (foil „łapie
  powietrze”) i jednostka siada na wodzie z dużą stratą prędkości. Na płyciźnie foil uderza w dno.
- **Sterowanie:** windfoil i kitefoil jak windsurfing i kite (te same pędniki i latawce). Na
  windfoilu Spacja to pompowanie, a Q/E na foilu opuszcza / podnosi dziób. **Wingfoil** to deska na
  foilu i trzymane w rękach pompowane skrzydło, bez masztu i linek (3–7 m²: przy wodowaniu i na
  płyciźnie zawodnik bierze skrzydło do wiatru — do 10 kn największe, od 30 kn najmniejsze): W/S przyciągasz /
  luzujesz skrzydło, A/D pochylasz deskę, Q/E skrzydło do przodu / do tyłu, a na start trzeba
  pompować — krótko, kilka razy Spacja. Moth i oba wielokadłubowce mają ster jak łódki (grot i fok).
- **Zima:** foile są tylko na lato; na lodzie ich żeglarze dostają najbliższy odpowiednik
  (deski na łyżwach, DN, bojer dwuosobowy, bojer klasyczny).

Panel pokazuje kartę **Foil**: unoszenie (jaką część ciężaru niesie już foil), wysokość lotu na tle
wysokości, przy której foil wyskakuje z wody, i podpowiedzi, co zrobić. W 3D deska albo kadłub
unosi się nad wodą na maszcie foila, w 2D jest przesunięty w stronę słońca, a pod nim widać przez
wodę skrzydła foila i cień.

## Statki powietrzne

W wyborze jednostki osobna grupa **W powietrzu**: **Helikopter**, **Hydroplan**, **Paralotnia**,
**Motoparalotnia** i **Balon**. Fizyka lotu jest na serwerze (`Aircraft.java`): wysokość w metrach
nad tym, co pod spodem (teren liczony jak relief 3D klienta), prędkość pionowa w m/s, prędkość
powietrzna w węzłach w skali wiatru (więc da się ją porównać z wiatrem z panelu). Wiatr rośnie z
wysokością (przy ziemi 70%, na 150 m 120% swobodnego wiatru) i skręca w prawo do 35°, więc
wysokość zmienia kurs. Wszystkie mają **pływaki**: lądują na lądzie albo na wodzie i na niej pływają.
Za szybkie opadanie przy przyziemieniu, za duża prędkość nad ziemią, lądowanie hydroplanem w
nierównym terenie albo wlecenie w zbocze to **katastrofa**: wrak wraca po chwili na swoje
lądowisko. W komórce burzowej (cumulonimbus) prądy rzucają maszyną i ją niszczą. Nie mają dział,
nikt na nie nie wsiada (ani z nich), boty je ignorują. Na zamarzniętym jeziorze pilot dostaje bojer
dwuosobowy (statki powietrzne latają tylko latem).

**Lądowiska** są generowane z mapą (`Airfields.java`) i widać je w 2D i w 3D: **lądowisko z H**
na płaskim lądzie przy mieście (helikopter startuje na nim z zatrzymanym wirnikiem), **łąka** z
krzyżem (balon na środku, motoparalotnia na zawietrznym skraju, przodem do wiatru),
**startowisko na wzgórzu** (dwa, na różne wiatry; paralotnia startuje z tego, które najlepiej
patrzy pod wiatr) i **slip dla hydroplanu** z długim pasem wody przed nim (samolot czeka na wodzie).
Przy każdym stoi rękaw wiatrowy. Na własnym lądowisku, w bezruchu, maszyna się naprawia. Wybranie
**tej samej** maszyny ponownie, gdy stoi na ziemi lub na wodzie, odstawia ją na lądowisko.

| Maszyna | Sterowanie | Jak lata |
|---|---|---|
| **Helikopter** | **Spacja / Shift** w górę / w dół (puszczone: trzyma wysokość), **W/S** manetka prędkości (zostaje; **X** zawis), **A/D** obrót | wirnik rozkręca się kilka sekund; w zawisie stoi w miejscu mimo wiatru, w locie do ok. 100 kn i znosi go wiatr; pułap 150 m; przy ziemi sam łagodnie przyziemia |
| **Hydroplan** | **W/S** gaz (zostaje; **X** jałowy), **Spacja / Shift** ster wysokości (puszczony: lot poziomy), **A/D** przechył | rozpędza się po wodzie, odrywa od ok. 46 kn (pod wiatr wcześniej) po pociągnięciu Spacją; poniżej 40 kn przeciąga i spada; wznoszenie kosztuje prędkość; wodowanie powyżej ok. 75 kn to katastrofa |
| **Paralotnia** | **W** rozbieg / speed-bar, **S** oba hamulce, **A/D** lewy / prawy hamulec, **Shift** „uszy” | start biegiem pod wiatr, aż skrzydło stanie; szybuje z opadaniem ok. 1 m/s (więcej na speed-barze i w ostrym skręcie); wiatr wiejący na zbocze nosi (noszenie zboczowe), za grzbietem ściąga w dół; w wodzie tylko wiosłuje |
| **Motoparalotnia** | jak paralotnia, a **Spacja / Shift** manetka gazu (zostaje; **X** jałowy) | gaz to wznoszenie do ok. 2 m/s; startuje z płaskiej łąki i z wody na pływakach |
| **Balon** | **Spacja / W** palnik, **Shift / S** wentyl, **A/D** obrót kosza | powłoka nagrzewa się i stygnie z opóźnieniem; leci z wiatrem na swojej wysokości, więc kierunek wybierasz wysokością; pułap ok. 180 m |

Panel maszyny (zamiast pulpitu żeglarskiego) pokazuje wysokość, prędkość pionową, prędkość
powietrzną i nad ziemią, wiatr na wysokości lotu, kadłub, moc wirnika / silnika / palnika, obie
manetki, nagrzanie powłoki balonu albo stan skrzydła. W 2D maszyna w powietrzu jest odsunięta od
swojego cienia tym bardziej, im wyżej leci; w 3D kamera podąża za nią w górę.

## Pory roku: zima

Każdy akwen ma porę roku wybraną przy zakładaniu („Pora roku”: **Lato** albo **Zima**; domyślnie lato).
Pora roku zostaje z akwenem do końca, widać ją na liście akwenów (❄️ zima), a serwis pogody wie, dla
jakiej pory liczy pogodę.

**Wejście do gry.** Po zalogowaniu nikt nie ląduje od razu na wodzie. Krok 1: wybierasz akwen z listy albo
zakładasz nowy. Krok 2: wybierasz jednostkę spośród tych, które pasują do pory roku akwenu. Strzałka
w oknie jednostek wraca do akwenów. Dopiero wtedy łódź startuje na wybranym akwenie. Po krótkim zerwaniu
połączenia wracasz do swojej łodzi bez wybierania od nowa.
Wiosnę i jesień można dołożyć tak samo (`Season` po stronie serwera i klienta).

Zimą jezioro jest zamarznięte:

- **Lód zamiast wody.** Żadnych fal, także w zatokach i lagunach: gładka, lśniąca tafla w kolorze
  bladego błękitu, ze spękaniami i łachami nawianego śniegu ułożonymi wzdłuż wiatru (w 2D i 3D).
  Ląd, lasy i dachy są pod śniegiem. Na lodzie nikt nie pływa i nie dryfuje, wrak nie tonie, tylko
  zostaje na lodzie, a spod płóz zamiast piany i bryzgów sypie się śnieżny pył.
- **Pogoda.** Mróz, mniej więcej od −10 do +2 °C (najzimniej w pogodne noce), śnieg zamiast deszczu
  (przelotny śnieg, ciągłe opady, zamieć przy sztormie), praktycznie bez burz. Wiatr jak latem,
  łącznie ze sztormami.
- **Tylko sprzęt lodowy.** Kto wpływa latem jachtem, na lodzie dostaje jego lodowy odpowiednik
  (jacht → bojer dwuosobowy, szkuner → bojer klasyczny, Omega i skuter → DN, deski → deski na
  łyżwach), a po powrocie na wodę z powrotem swoją jednostkę. Wybór na lodzie i na wodzie jest
  zapamiętywany osobno. Boty pływają bojerami i nikogo nie ścigają, bo nie mają dział. Start i
  naprawa jak dawniej: przy porcie, na lodzie (bojer na hamulcu postojowym przy nabrzeżu się naprawia).

### Bojery

Żagiel na trzech płozach: dwie po bokach na płozie poprzecznej i jedna sterowa (w DN i dwuosobowym
z przodu, w klasycznym z tyłu). Żagiel pracuje w wietrze pozornym: płozy prawie nie hamują, więc
bojer rozpędza się, aż wiatr pozorny przyjdzie niemal z dziobu.

| Bojer | Na półwietrze (HUD) | Inne |
| --- | --- | --- |
| DN (1 os.) | ok. 3,8× wiatru przy 7–8 kn (29 kn), 3× przy 15 kn (44 kn), ok. 2× przy 25 kn | najzwinniejszy, kładzie się najłatwiej (30°) |
| dwuosobowy | ok. 2,8× przy 15 kn (41 kn) | stabilniejszy (32°), wolniej przyspiesza |
| klasyczny | ok. 3,2× przy 15 kn (48 kn) | rozpędza się kilkanaście sekund, skręca ciężko |

- Pod wiatr najlepiej ok. 45–50° od wiatru (wtedy idzie z prędkością wiatru i więcej); w linii
  wiatru i do ok. 25° od niej żagiel łopocze, a ze stania bojer w ogóle nie ruszy.
- Brak dryfu: płozy trzymają bokiem. Z poluzowanym szotem bojer sunie bardzo daleko (z 40 kn
  zwalnia do połowy po ok. 5 s), a hamuje tylko ostrząc do wiatru — z wybranym szotem staje
  w kilka sekund. Hamulec postojowy (K) służy do parkowania, nie do hamowania.
- Steruje się płozą: potrzebna prędkość, a stojący bojer załoga obraca powoli. Przy dużej
  prędkości płozy trzymają tylko do pewnego przyspieszenia: zbyt ostry skręt poszerza łuk i
  ściera prędkość (poślizg).
- Hiking: gdy boczna siła żagla przeważy ciężar załogi, nawietrzna płoza idzie w górę; przy
  zbyt dużej sile (np. pełny szot w szkwale lub sztormie) bojer się kładzie i stoi kilka sekund.
  Auto-szot (T) sam luzuje, gdy płoza się unosi.
- Sterowanie: A/D płoza, G stawia żagiel (Shift+G zrzuca), W/S szot, X puszcza szot, K hamulec.

### Windsurfing i kite na łyżwach

Pędnik windsurfingowy i latawiec (ten sam lot latawca co latem) na deskach z płozami. Na lodzie
nie ma startu z wody ani pływania: z położonym pędnikiem stoisz i chodzisz po lodzie. Deski są
szybsze od wiatru, długo suną siłą rozpędu i nie wchodzą w ślizg (nie ma czego pryskać), kite
rusza od ok. 10 kn. Skoki z latawcem lądują na twardym lodzie: zbyt szybkie opadanie to twarde
lądowanie albo upadek, który kosztuje trochę „kadłuba”. Windsurfer nie ma tu fali do wybicia.
Mieszkańcy miasteczek zimą też wychodzą na lód na deskach z płozami, gdy wieje, a gdy nie wieje,
siedzą w domu.

## Załoga

Większe jednostki zabierają załogę: **dwumasztowiec** 5 osób oprócz kapitana, **jacht** 3, **omega** 2,
**skuter** 1 (na tylnym siodełku). Deski nie zabierają nikogo.

- **Wejście na pokład:** podpłyń dowolną jednostką do łodzi innego gracza na ok. 20 m (burta do burty)
  i kliknij ją (w 3D zwykły klik, nie przeciąganie kamery). Obie łodzie muszą płynąć wolno: każda do ok.
  6 kn, względem siebie do ok. 3 kn. W walce (10 s po obrażeniach, jak przy zmianie jednostki) nie da się
  przesiąść; boty nie zabierają załogi. Najechanie myszą na łódź podpowiada, czy się da.
- **Kapitan** widzi prośbę „… chce wejść na pokład” i przyjmuje ją (**Enter** albo „Przyjmij”) lub
  odrzuca (**Esc** albo „Odrzuć”). Bez odpowiedzi prośba wygasa po 20 s. Kilka próśb czeka w kolejce;
  gdy zabraknie miejsc, reszta dostaje odmowę.
- **Na pokładzie** twoja łódź znika z wody, a ty płyniesz łodzią kapitana: kamera podąża za nią, panel
  pokazuje jej prędkość, wiatr, przechył i kadłub, ale steruje tylko kapitan. Załoga obsługuje działa
  (**1**/**2**, jak kapitan): strzały są strzałami łodzi, przeładunek jest jeden dla wszystkich na pokładzie,
  ale każdy członek załogi skraca go o 10% (najwyżej o 30%). Na pokładzie nie zmienisz jednostki.
- **Zejście:** **L** albo „Wysiądź”: twoja łódź wraca obok, po stronie z większą ilością wody, w spoczynku
  (gdy obok nie ma dla niej wody, np. kil w lagunie, przy najbliższym porcie). Kapitan może wysadzić
  członka załogi (✕ przy nazwisku). Załoga schodzi sama, gdy kapitan opuści akwen albo zniknie z gry, gdy
  zmieni łódź na mniejszą (schodzą ostatni, którzy weszli) oraz gdy łódź zatonie: wtedy, jak wrak,
  wypływa z najbliższego portu.

## Mapy i laguny

Ląd jest niski i łagodny: plaże przy brzegu, zalesione pagórki w głębi wysp. Na każdym akwenie jest
jedna duża **laguna**: płytka, płaska zatoka za piaszczystą mierzeją z szerokim przesmykiem (przy
dużych lagunach z dwoma), z której zawsze da się wypłynąć. Woda ma tam od ok. 0,7 m nad mierzeją do
ok. 1,5 m pośrodku (miejscami 1,7 m), więc deski startują w lagunie, a zawodnik zawsze może stanąć. Jachty, szkunery
i omegi osiadają na mierzei (skuter i deski przechodzą nad nią); szlaki wodne i porty omijają laguny.
**Fale** rosną z wiatrem według skali Beauforta. Wysokość fali to wysokość typowa dla rozwiniętego
morza przy danym średnim wietrze, w porywistym wietrze trochę większa: przy bryzie ok. 15 kn ok. 1,3 m,
przy wietrze 7°B (ok. 30 kn) ok. 4 m, przy sztormie 8°B (34–40 kn) ok. 5,5 m, w huraganie (12°B, ok. 65 kn)
ponad 13 m. Morze nie narasta od razu,
tylko w ciągu kilku minut po tym, jak wiatr się wzmoże. W 3D fala jest rysowana w skali od ok. 1,3 m
w górę (sztormowa fala 5,5 m ma 5,5 m od grzbietu do doliny), a w sztormie jest też dłuższa, do ok.
150 m. Fala zwalnia łodzie, ale nie bez końca: opór rośnie tylko do fali ok. 6 m.
Przy brzegu fala czuje dno: nad płycizną rośnie i stromieje, a fala wyższa niż pozwala głębokość
załamuje się i gaśnie na plaży, zamiast zalewać ląd. Dno łagodnie opada przy brzegu (plaże, mierzeje
i laguny mają głębokość jak wyżej), a dalej otwarta woda szybko robi się głęboka: typowo ok. 12 m na
dużym akwenie, do ok. 27 m na otwartym morzu mega i giga. Huraganowa fala ma tam 9–16 m, a na
płyciznach przy brzegu się załamuje. W lagunie zostaje z niej drobna
zmarszczka. Na krawędzi akwenu jednostka ślizga się wzdłuż granicy, zamiast się na niej zatrzymywać.

**Fale to fizyka, nie tylko obraz.** Serwer liczy morze akwenu (`SeaState`), a klient w 3D rysuje
dokładnie tę samą powierzchnię w tej samej chwili zegara serwera, więc łódź płynie po tych falach, które
ją niosą. Morze to układy fal: długa martwa fala z wiatrem, krótsza fala krzyżująca i drobna zmarszczka.
Każdy układ ma stały kierunek i długość fali. Gdy wiatr skręci albo zmieni się okres, nowy układ narasta,
a stary w ciągu ok. 45 s wygasa. Nic się nie przeskakuje ani nie obraca w miejscu. Fala działa na kadłub
tak jak w liniowej teorii fal:
- woda pod powierzchnią krąży (na grzbiecie płynie z falą, w dolinie pod falę) i przenosi łódź po dnie;
- prędkość łodzi względem wody rośnie, gdy zjeżdża po przedniej ścianie fali, i spada na tylnej ścianie
  fali przed nią. Łódź płynąca mniej więcej z prędkością fali łapie ją i jest niesiona (zalążek surfingu).

Działa to na łodzie żaglowe, deski, skuter i motorówkę. Liczy się różnica między dziobem a rufą, więc długi
trimaran przejeżdża po krótkiej fali, a deskę ona szarpie. Skoki windsurfera wychodzą z prawdziwych ścian
tych samych fal. Na kotwicy i na lodzie fal nie ma.
Szlaki mają oznakowanie śródlądowe: jeden kierunek na szlak (z południa na północ albo ze wschodu na zachód), czerwone walce po prawej, zielone stożki po lewej.

**Mega i giga akweny.** Poza małymi, średnimi i dużymi są dwa ogromne rozmiary: **mega** (ok. 4,2 × 2,4 km,
9 razy większy od dużego, do 40 łódek) i **giga** (ok. 12,6 × 7 km, 9 razy większy od mega, do 60 łódek).
Mają własny generator: kilka dużych, zaokrąglonych wysp z łagodnymi zatokami i cyplami, przy każdej parę małych
wysepek, a między grupami szerokie pasy otwartej wody (ląd to ok. 7–8% akwenu, na dużym ok. 13%). Duże wyspy mają
po lagunie, port wypada co ok. 85–115 jednostek wybrzeża (na giga do 30 portów), między portami są oznakowane
szlaki. Nowi gracze pojawiają się obok innych, boty i boje zdrowia trzymają się ludzi, a po zatonięciu wypływa się
z najbliższego portu. W 3D kompas pokazuje też kierunek do najbliższych portów, w 2D kółkiem myszy można oddalić
widok aż do całego akwenu.

**Życie na plażach.** Gdy mocniej wieje, z domów w miasteczkach wychodzą miejscowi windsurferzy
i kitesurferzy (w każdym miasteczku grupka do sześciu osób, tym większa, im większe miasteczko). Każdy
idzie ze swojego domu z deską pod pachą na najbliższą piaszczystą plażę (najchętniej nad lagunę),
na piasku takluje żagiel albo rozkłada latawiec, a potem pływają razem przy brzegu w poprzek
wiatru, robią zwroty przez rufę na końcach halsów i od czasu do czasu skaczą. Windsurferzy wypływają
od ok. 10 kn, kiterzy od ok. 15 kn; gdy wiatr słabnie, schodzą z wody po kolei i wracają do swoich
domów, a po zmroku nikt nie pływa. To tylko tło liczone w przeglądarce (bez serwera i bez ruchu
w sieci): nie da się w nich trafić ani w nie wpłynąć, a oni sami schodzą z drogi łodziom graczy.
Nawet na akwenach mega i giga nie przycinają obrazu: plaże i ścieżki miasteczek liczą się w tle,
po kawałku w każdej klatce (najpierw te najbliżej gracza), a kto po flaucie wciąż jest daleko
poza zasięgiem wzroku, ten po dwóch minutach jest już po prostu w domu.

**Mewy.** Nad wodą w 3D krążą luźne stada mew (algorytm stada, boids): szybują, leniwie machają
skrzydłami, przechylają się w zakrętach, a samotna mewa w świeżym wietrze potrafi zawisnąć pod wiatr.
Latają tylko wokół gracza (koszt nie zależy od rozmiaru akwenu), o zmierzchu odlatują, a o świcie wracają,
w deszczu i mgle jest ich mniej, w burzy i sztormie nie ma ich wcale, a ich liczba zależy od jakości grafiki.

## Boje graczy

Na akwenie można stawiać własne boje, np. jako metę, punkt zwrotny albo znak dobrego wiatru. To tylko
znaki nawigacyjne: nie mają fizyki, nic się o nie nie rozbija, a boty ich nie zauważają. Nie mylić
z pomarańczowymi bojami naprawczymi.

- **Boje prywatne** (mniejsze, fioletowe, z numerem 1–10) widzisz tylko ty. Możesz mieć 10; jedenasta
  zastępuje najstarszą.
- **Boje wspólne** (żółte tyczki z krzyżem na szczycie, numerowane I, II, III) widzą wszyscy na akwenie,
  z podpisem, kto je postawił. Możesz mieć 3; czwarta przenosi twoją najstarszą wspólną boję, która
  zachowuje swój numer.

| | Widok 2D | Widok 3D |
|---|---|---|
| Boja prywatna | klik na wodzie albo **B** (przy łodzi) | **B**: podpłyń w to miejsce |
| Boja wspólna | **Shift+klik** albo **Shift+B** | **Shift+B** |
| Usuń swoją boję | prawy klik na niej albo **N** (najbliższa łodzi, do ok. 15 m) | **N** |
| Usuń wszystkie swoje prywatne | **Shift+N** | **Shift+N** |

Boję da się postawić tylko na wodzie (laguna też się liczy); klik na lądzie albo poza akwenem nic nie
robi. Podwójny klik dalej centruje widok, dlatego boja z kliknięcia pojawia się po ułamku sekundy.
Boje zostają po zatopieniu i po zmianie jednostki, a znikają, gdy opuścisz akwen (zmiana akwenu albo
wyjście z gry na dłużej niż 45 s). Po zmroku świecą na żółto i fioletowo; w 3D widać je też na pasku
kompasu.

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

Testy: `mvn verify` (backend) i `npm test` (frontend). Testy budżetu klatki
(`*.budget.spec.ts`, mierzą czas na zegarze) idą osobno: `npm run test:budget`, kiedy nic innego nie
obciąża procesora. To samo uruchamia CI (`.github/workflows/ci.yml`) razem z buildem obrazów
produkcyjnych.

## Punkty API i WebSocket

- Auth API: `/api/auth/register`, `/login`, `/refresh`, `/logout`, `/me`, `/public/stats` (port 8084)
- Simulation WS: `/ws/simulation?token=<JWT>` (port 8083). Boje graczy: `placeMark` (`shared`, opcjonalnie
  `x`/`y`, bez nich boja staje przy łodzi), `removeMark` (`id`), `clearMarks` (`shared`); serwer dokleja
  `"marks":{"shared":[...],"mine":[...]}` tylko do ramki, w której coś się zmieniło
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
