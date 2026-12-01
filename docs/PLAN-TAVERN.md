# Pomysł: tawerna w porcie (odłożone)

Status: **zapisany pomysł, nie realizujemy teraz** (decyzja z 2026-12-01). Przed startem trzeba
podjąć trzy decyzje z sekcji „Otwarte decyzje”.

## Idea

Po zacumowaniu w porcie gracz może wejść do tawerny. Może tam posłuchać szant, kupić potrzebne
rzeczy, nakarmić załogę i dać jej odpocząć. Tawerna spina porty, pogodę i rozgrywkę: plotki
rybaków to prognoza na dłuższy horyzont.

## Rozgrywka

- **Cumowanie:** zakotwiczenie przy kei (dziś to już naprawia kadłub). Pojawia się komunikat
  „Zacumowano: <port>” i przycisk **Wejdź do tawerny**. Port jest strefą ciszy: zacumowanej łódki
  nie da się ostrzelać.
- **Widok tawerny:** nakładka na grę, łódka stoi przy kei. Wnętrze rysowane proceduralnie
  (belki, beczki, latarnie, bywalcy), bez zewnętrznych grafik. Zakładki:
  - **🎵 Szanty:** muzyka w tle, wybór utworu; śpiew podnosi morale.
  - **🛒 Kram:** zestaw naprawczy, prowiant, kule armatnie (wprowadzić amunicję), żagle i liny,
    mapy. Ceny różnią się między portami.
  - **🍲 Kuchnia:** posiłek gasi głód.
  - **🛏️ Koje:** odpoczynek; zmęczenie spada z czasem gry (godzina gry = 10 min).
  - **🗣️ Plotki:** pogoda z weather-service z dłuższym wyprzedzeniem i mniejszą pewnością;
    później zlecenia przewozu między portami.
- **Załoga w rejsie:**
  - zmęczenie (praca żaglami, zła pogoda) spowalnia refowanie i trym;
  - głód obniża morale;
  - niskie morale wydłuża przeładowanie dział;
  - paski stanu na HUD.
- **Monety:** za przepłynięty dystans, zatopienie bota, nowy port, zlecenia.

## Architektura

- **Nowy mikroserwis `harbor-service`** (PostgreSQL): portfel, ekwipunek, stan załogi, ceny per
  port, zakupy zatwierdzane wyłącznie przez serwer.
- **`simulation-service`:** wykrywa cumowanie i strefę ciszy, liczy zmęczenie i głód w rejsie,
  stosuje wpływ załogi na fizykę i działa.
- **`weather-service`:** dostarcza prognozę na dłuższy horyzont dla plotek.
- **Frontend:** komponent tawerny (nakładka), sklep, stan załogi w HUD.

## Szanty: kwestie prawne

Większość polskich szant to utwory chronione. Nagrania są chronione nawet wtedy, gdy sam utwór
jest tradycyjny. Opcje:

1. **Melodie z domeny publicznej** („Drunken Sailor”, „Leave Her, Johnny”, „Wellerman”,
   „Bound for South Australia”) odgrywane syntezatorem w przeglądarce (Web Audio). Bez plików
   i licencji.
2. **Nagrania na licencji CC0 / CC-BY** (np. Wikimedia Commons, Free Music Archive) z podpisem
   autorów.
3. **Własne lub zamówione nagrania.**

Przed wdrożeniem nagrań trzeba sprawdzić licencje (to nie jest porada prawna).

## Etapy

- **T1:** cumowanie i strefa ciszy, widok tawerny, szanty, kuchnia i koje, stan załogi
  (na początek tylko w trakcie sesji).
- **T2:** `harbor-service` z bazą, monety, kram, amunicja i zestawy naprawcze, zapis postępu.
- **T3:** plotki o pogodzie, zlecenia przewozu, różne ceny w portach.

## Otwarte decyzje

1. Źródło szant: opcja 1, 2 czy 3?
2. Czy potrzeby załogi mają realnie karać (wolniejsze manewry i przeładowanie), czy tylko dawać
   bonusy?
3. Czy zapis monet i ekwipunku między sesjami (T2) od razu, czy najpierw sama T1?
