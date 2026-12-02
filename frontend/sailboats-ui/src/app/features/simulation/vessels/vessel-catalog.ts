// Client-side catalogue of vessel classes: names, UI stats and render sizes.
// Physics lives on the server (simulation-service VesselClass); keep the ids
// in sync. No Angular, no three.js.
import { Season, VesselClass } from '../../../store/simulation/simulation.models';

export interface VesselSpec {
  id: VesselClass;
  name: string;
  short: string;
  description: string;
  /** Hull length in world units (renderers scale models to this). */
  length: number;
  /** Beam (width) in world units. */
  beam: number;
  /** Masts: 0 = board/kite rig or none (jet ski, motor yacht), 1 = sloop/dinghy/multihulls, 2 = schooner. */
  masts: 0 | 1 | 2;
  /** Has a jib/foresail the player trims separately (F / E / Q keys). */
  hasJib: boolean;
  /** Small outboard (lower / raise, start / stop, throttle). */
  engine: boolean;
  /** The engine is an inboard (cruising cat, trimaran): nothing to lower, P starts it, R/V the lever. */
  inboard?: boolean;
  /** Engine-only craft (jet ski, motor yacht): W/S throttle, no sails, the wind does not drive it. */
  motor?: boolean;
  /** Heel at which it capsizes (deg); none = ballasted keelboat, rounds up instead. */
  capsizeDeg?: number;
  /** Multihull: 2 hulls (catamaran) or 3 (trimaran). */
  hulls?: 2 | 3;
  /**
   * Multihull: beyond this heel (deg) the windward hull / float is clear of the
   * water (server: Multihulls, the heel with every hull down plus a margin).
   */
  flyHeelDeg?: number;
  /** Heel worth a warning (deg) when it is not the keelboats' 22 deg (multihulls: well short of the capsize). */
  heelWarnDeg?: number;
  /** One more fact for the picker's last line (e.g. the top speed). */
  meta?: string;
  /** Edge of the no-go zone, deg off the wind (= the server polar's first non-zero angle). */
  noGoDeg: number;
  /** Cannons per side (0 = unarmed). */
  gunsPerSide: number;
  /** Minimum true wind in display knots to sail at all (kite), else 0. */
  minWindKnots: number;
  /** Planes (jumps in speed) above this display-knot wind, else 0. */
  planingKnots: number;
  /** 1..5 ratings for the picker. */
  stats: { speed: number; agility: number; toughness: number; firepower: number };
  /** Ice craft: sails only on a frozen (winter) lake; every other class only on open water. */
  ice?: boolean;
  /** Iceboat (bojer): a sail on three runners - steered with the runners, one sheet, no jib or engine. */
  iceboat?: boolean;
  /** Crew aboard (iceboats: one, two or a whole crew). */
  crew?: number;
  /**
   * Aircraft (server: Aircraft): which one. They fly, start from their own
   * landing sites, float on floats; open water lakes only, unarmed, no crew.
   */
  air?: AircraftKind;
  /** Surfers (server: Surfing): the surfboard, or the foil board that rises on its foil. */
  surf?: 'board' | 'foil';
  /** Aircraft: wingspan / rotor diameter / envelope diameter (world units). */
  span?: number;
}

export type AircraftKind = 'helicopter' | 'floatplane' | 'paraglider' | 'paramotor' | 'balloon';

export const VESSELS: Record<VesselClass, VesselSpec> = {
  sloop: {
    id: 'sloop',
    noGoDeg: 28,
    name: 'Jacht',
    short: 'Jacht',
    description: 'Uniwersalny slup z grotem i fokiem. Dobry na każdą pogodę, dwie armaty na burtę.',
    length: 1.5,
    beam: 0.55,
    masts: 1,
    hasJib: true,
    engine: true,
    gunsPerSide: 2,
    minWindKnots: 0,
    planingKnots: 0,
    stats: { speed: 3, agility: 3, toughness: 3, firepower: 3 },
  },
  schooner: {
    id: 'schooner',
    noGoDeg: 32,
    name: 'Dwumasztowiec',
    short: 'Szkuner',
    description:
      'Ciężki szkuner z dwoma masztami. Wolno przyspiesza i ciężko skręca, ale w mocnym wietrze jest najszybszym kadłubem, wytrzyma najwięcej i ma trzy armaty na burtę.',
    length: 2.4,
    beam: 0.8,
    masts: 2,
    hasJib: true,
    engine: true,
    gunsPerSide: 3,
    minWindKnots: 0,
    planingKnots: 0,
    stats: { speed: 4, agility: 1, toughness: 5, firepower: 5 },
  },
  omega: {
    id: 'omega',
    noGoDeg: 30,
    capsizeDeg: 46,
    name: 'Omega',
    short: 'Omega',
    description:
      'Lekka łódka mieczowa: bardzo zwrotna, w bryzie wchodzi w ślizg, ale łatwo się wywraca i niewiele wytrzyma. Jedno lekkie działo na burtę.',
    length: 1.0,
    beam: 0.42,
    masts: 1,
    hasJib: true,
    engine: true,
    gunsPerSide: 1,
    minWindKnots: 0,
    planingKnots: 16,
    stats: { speed: 2, agility: 5, toughness: 2, firepower: 1 },
  },
  windsurf: {
    id: 'windsurf',
    noGoDeg: 40,
    capsizeDeg: 50,
    name: 'Windsurfing',
    short: 'Windsurf',
    description:
      'Deska z żaglem. Od ok. 10 kn wchodzi w ślizg i mknie najszybciej z jednostek z żaglem. Bez uzbrojenia — boty jej nie zaczepiają, dopóki sama nie zaatakuje.',
    length: 0.6,
    beam: 0.18,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 10,
    stats: { speed: 4, agility: 5, toughness: 1, firepower: 0 },
  },
  kite: {
    id: 'kite',
    noGoDeg: 34,
    capsizeDeg: 55,
    name: 'Kitesurfing',
    short: 'Kite',
    description:
      'Deska z latawcem. Rusza dopiero od ok. 15 kn, ale jest najszybsza i świetnie idzie na wiatr. W szkwale trzeba odpuścić latawiec, inaczej nim rzuci. Bez uzbrojenia.',
    length: 0.55,
    beam: 0.16,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 15,
    planingKnots: 0,
    stats: { speed: 5, agility: 4, toughness: 1, firepower: 0 },
  },
  jetski: {
    id: 'jetski',
    noGoDeg: 0,
    name: 'Skuter wodny',
    short: 'Skuter',
    description:
      'Mocny silnik i żadnych żagli — wiatr nie jest mu do niczego potrzebny. Najszybszy na płaskiej wodzie, na fali skacze i zwalnia. Płytkie zanurzenie: wpływa do lagun. Kruchy i bez uzbrojenia.',
    length: 0.66,
    beam: 0.26,
    masts: 0,
    hasJib: false,
    engine: false,
    motor: true,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    stats: { speed: 5, agility: 5, toughness: 1, firepower: 0 },
  },
  catamaran: {
    id: 'catamaran',
    noGoDeg: 35,
    capsizeDeg: 30,
    hulls: 2,
    flyHeelDeg: 4.5,
    heelWarnDeg: 20,
    name: 'Katamaran',
    short: 'Katamaran',
    description:
      'Mały, lekki katamaran plażowy: dwa kadłuby, trampolina, obrotowy maszt, grot i fok. Dużo szybszy od jachtu, najszybszy w półwietrze i baksztagu. W bryzie unosi nawietrzny kadłub, a przeciążony się wywraca. Zwrot przez sztag robi wolniej niż jednokadłubowiec. Płytkie zanurzenie: wpływa do lagun i ląduje na plaży. Bez silnika i bez dział.',
    length: 1.05,
    beam: 0.5,
    masts: 1,
    hasJib: true,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    meta: 'do 20 kn',
    stats: { speed: 4, agility: 4, toughness: 1, firepower: 0 },
  },
  luxcat: {
    id: 'luxcat',
    noGoDeg: 40,
    hulls: 2,
    // Lifts a hull only when hard pressed (server Multihulls: flat 3 deg + 0.5).
    flyHeelDeg: 3.5,
    name: 'Katamaran luksusowy',
    short: 'Lux-kat',
    description:
      '15-metrowy katamaran turystyczny: salon z panoramicznymi oknami, flybridge ze sterówką, leżaki na dziobie. Wolniejszy od małego katamaranu i słabo idzie na wiatr, ale prawie się nie przechyla i nie wywraca. Dwa silniki stacjonarne. Nocą świeci oknami i lampami pokładowymi. Bez dział.',
    length: 3.0,
    beam: 1.6,
    masts: 1,
    hasJib: true,
    engine: true,
    inboard: true,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    meta: 'silniki ok. 9 kn',
    stats: { speed: 3, agility: 2, toughness: 5, firepower: 0 },
  },
  trimaran: {
    id: 'trimaran',
    noGoDeg: 38,
    capsizeDeg: 16,
    hulls: 3,
    flyHeelDeg: 2.5,
    heelWarnDeg: 11,
    name: 'Trimaran oceaniczny',
    short: 'Trimaran',
    description:
      'Ogromny trimaran regatowy klasy Ultim: 32 m długości, 23 m szerokości, maszt 35 m. Na półwietrze płynie dużo szybciej niż wiatr, ale długo się rozpędza i ciężko skręca. W bryzie unosi nawietrzny pływak; przeciągnięty w sztormie potrafi się wywrócić. Silnik stacjonarny do manewrów w porcie. Bez dział.',
    length: 6.4,
    beam: 4.6,
    masts: 1,
    hasJib: true,
    engine: true,
    inboard: true,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    meta: 'do 44 kn',
    stats: { speed: 5, agility: 1, toughness: 4, firepower: 0 },
  },
  motoryacht: {
    id: 'motoryacht',
    noGoDeg: 0,
    name: 'Luksusowa motorówka',
    short: 'Motorówka',
    description:
      'Duży, luksusowy jacht motorowy: smukły biały kadłub, przyciemniana szyba, opalarnia na dziobie. Sam silnik, bez żagli. Ciężki, ale mocny: rozpędza się stopniowo aż do ok. 54 kn (100 km/h) i w ślizgu ciągnie wielki kilwater. Przy dużej prędkości skręca szerokim łukiem, na fali trochę zwalnia. Manetka zostaje tam, gdzie ją ustawisz. Bez dział.',
    length: 3.8,
    beam: 1.0,
    masts: 0,
    hasJib: false,
    engine: false,
    motor: true,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    meta: 'do 54 kn (100 km/h)',
    stats: { speed: 5, agility: 3, toughness: 5, firepower: 0 },
  },
  // ---- winter: on the frozen lake ----
  iceboat_dn: {
    id: 'iceboat_dn',
    noGoDeg: 25,
    capsizeDeg: 30,
    name: 'Bojer DN',
    short: 'DN',
    description:
      'Jednoosobowy bojer klasy DN: lekki, niski i piekielnie szybki — na półwietrze dwa do czterech razy szybszy od wiatru. Steruje się przednią płozą (potrzebna prędkość), hamuje tylko ostrząc do wiatru. W szkwale luzuj szot, bo nawietrzna płoza idzie w górę i bojer się kładzie.',
    length: 0.75,
    beam: 0.48,
    masts: 1,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    stats: { speed: 5, agility: 4, toughness: 1, firepower: 0 },
    ice: true,
    iceboat: true,
    crew: 1,
  },
  iceboat_duo: {
    id: 'iceboat_duo',
    noGoDeg: 25,
    capsizeDeg: 32,
    name: 'Bojer dwuosobowy',
    short: 'Bojer 2os.',
    description:
      'Bojer dla dwojga: większy żagiel i dwie osoby balastu, więc stabilniejszy od DN-a i trochę wolniej się rozpędza. Płozy trzymają bokiem — nie znosi go na zawietrzną — i daleko sunie siłą rozpędu.',
    length: 1.1,
    beam: 0.7,
    masts: 1,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    stats: { speed: 4, agility: 3, toughness: 2, firepower: 0 },
    ice: true,
    iceboat: true,
    crew: 2,
  },
  iceboat_classic: {
    id: 'iceboat_classic',
    noGoDeg: 27,
    capsizeDeg: 30,
    name: 'Bojer klasyczny',
    short: 'Bojer klas.',
    description:
      'Wielki, wieloosobowy bojer dawnego typu: ogromne ożaglowanie na długiej ramie i płoza sterowa z tyłu. Wolno się rozpędza i ciężko skręca, ale w mocnym wietrze nic go nie dogoni. Najwytrzymalszy z bojerów.',
    length: 2.6,
    beam: 1.5,
    masts: 1,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    stats: { speed: 5, agility: 1, toughness: 3, firepower: 0 },
    ice: true,
    iceboat: true,
    crew: 5,
  },
  ice_windsurf: {
    id: 'ice_windsurf',
    noGoDeg: 35,
    capsizeDeg: 50,
    name: 'Windsurfing na łyżwach',
    short: 'Ice-surf',
    description:
      'Pędnik windsurfingowy na desce z łyżwami. Na lodzie nie ma startu z wody ani pływania: stoisz, stawiasz żagiel i mkniesz szybciej od wiatru. Puszczona deska długo sunie siłą rozpędu.',
    length: 0.6,
    beam: 0.18,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    stats: { speed: 4, agility: 5, toughness: 1, firepower: 0 },
    ice: true,
  },
  ice_kite: {
    id: 'ice_kite',
    noGoDeg: 32,
    capsizeDeg: 55,
    name: 'Kite na łyżwach',
    short: 'Ice-kite',
    description:
      'Latawiec i deska na płozach. Rusza już od ok. 10 kn, po lodzie ślizga się szybciej od wiatru. Skoki lądują na twardym lodzie: ląduj miękko, bo upadek boli.',
    length: 0.55,
    beam: 0.16,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 10,
    planingKnots: 0,
    stats: { speed: 5, agility: 4, toughness: 1, firepower: 0 },
    ice: true,
  },
  // ---- aircraft: they fly (open water lakes) ----
  helicopter: {
    id: 'helicopter',
    noGoDeg: 0,
    name: 'Helikopter',
    short: 'Helikopter',
    description:
      'Lekki śmigłowiec na pływakach. Czeka na lądowisku (H) na lądzie, z zatrzymanym wirnikiem. Spacja rozkręca wirnik i podnosi go w górę, Shift opuszcza; puszczony trzyma wysokość, a w zawisie stoi w miejscu mimo wiatru. W/S manetka prędkości (zostaje, gdzie ją ustawisz), A/D obrót. Ląduje na lądowisku, na płaskim lądzie albo na wodzie. Bez dział.',
    length: 1.9,
    beam: 0.5,
    span: 2.0,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    meta: 'do 100 kn, pułap 150 m',
    stats: { speed: 4, agility: 5, toughness: 3, firepower: 0 },
    air: 'helicopter',
  },
  floatplane: {
    id: 'floatplane',
    noGoDeg: 0,
    name: 'Hydroplan',
    short: 'Hydroplan',
    description:
      'Samolot na pływakach (z kółkami w pływakach). Czeka na wodzie przy slipie. W/S manetka gazu, Spacja / Shift ster wysokości (puszczony: lot poziomy), A/D przechył i skręt. Odrywa się od ok. 46 kn (pod wiatr wcześniej), a poniżej 40 kn przeciąga i spada, dopóki nie nabierze prędkości. Wznoszenie kosztuje prędkość. Wodowanie lub lądowanie za szybko albo w terenie to katastrofa. Bez dział.',
    length: 1.7,
    beam: 0.5,
    span: 2.2,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    meta: 'do 115 kn, przeciągnięcie < 40 kn',
    stats: { speed: 5, agility: 2, toughness: 3, firepower: 0 },
    air: 'floatplane',
  },
  paraglider: {
    id: 'paraglider',
    noGoDeg: 0,
    name: 'Paralotnia',
    short: 'Paralotnia',
    description:
      'Skrzydło i pilot w uprzęży z pływakiem. Start ze zbocza na wzgórzu: W to rozbieg pod wiatr, aż skrzydło stanie nad głową i poleci. Szybuje, cały czas opadając (ok. 1 m/s): A/D lewy / prawy hamulec (skręt, w ostrym skręcie opada szybciej), W speed-bar, S oba hamulce, Shift „uszy” (szybsze zejście). Wiatr wiejący na zbocze daje noszenie: można latać wzdłuż grzbietu, ale nie wysoko nad nim. W końcu trzeba wylądować — na płaskim albo na wodzie.',
    length: 0.4,
    beam: 0.3,
    span: 2.2,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    meta: 'ok. 20 kn, opadanie ok. 1 m/s',
    stats: { speed: 1, agility: 4, toughness: 1, firepower: 0 },
    air: 'paraglider',
  },
  paramotor: {
    id: 'paramotor',
    noGoDeg: 0,
    name: 'Motoparalotnia',
    short: 'Motoparal.',
    description:
      'Paralotnia z silnikiem na plecach i pływakami. Startuje z łąki (albo z wody): Spacja / Shift manetka gazu (zostaje, gdzie ją ustawisz), W rozbieg. Gaz to wznoszenie, bez gazu szybuje jak paralotnia. A/D hamulce, S oba hamulce, W speed-bar. Bez dział.',
    length: 0.45,
    beam: 0.35,
    span: 2.4,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    meta: 'ok. 22 kn, wznoszenie do 2 m/s',
    stats: { speed: 2, agility: 4, toughness: 1, firepower: 0 },
    air: 'paramotor',
  },
  balloon: {
    id: 'balloon',
    noGoDeg: 0,
    name: 'Balon',
    short: 'Balon',
    description:
      'Balon na ogrzane powietrze, kosz stoi na łące. Spacja (lub W) palnik, Shift (lub S) wentyl — z opóźnieniem: powłoka nagrzewa się i stygnie przez kilka sekund. Sterować się nim nie da, leci z wiatrem; wyżej wieje mocniej i z innego kierunku, więc kurs wybierasz wysokością. A/D tylko obraca kosz. Ląduje na polu albo na wodzie — za szybkie opadanie to katastrofa.',
    length: 0.35,
    beam: 0.35,
    span: 3.4,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    meta: 'leci z wiatrem, pułap ok. 180 m',
    stats: { speed: 1, agility: 1, toughness: 2, firepower: 0 },
    air: 'balloon',
  },
  surfing: {
    id: 'surfing',
    noGoDeg: 0,
    name: 'Surfing',
    short: 'Surfing',
    description:
      'Deska surfingowa: wiosłujesz leżąc (W), łapiesz falę i wstajesz Spacją. Na fali ciągnie cię grawitacja po jej stoku — A/D to dolny skręt i cutback. Prosto w dół kończy zjazd, przez grzbiet tracisz falę, za stromo to wywrotka. Fale poniżej 0,4 m się nie łapią; największe i najczystsze są na rafach. Bez żagla, bez dział.',
    length: 0.5,
    beam: 0.14,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    meta: 'wiosłowanie do ok. 5 kn, na fali ~10–15 kn',
    stats: { speed: 3, agility: 5, toughness: 1, firepower: 0 },
    surf: 'board',
  },
  foilsurfing: {
    id: 'foilsurfing',
    noGoDeg: 0,
    name: 'Foilsurfing',
    short: 'Foil',
    description:
      'Deska z hydroskrzydłem: łapiesz falę jak surfer, a potem skrzydło unosi deskę pół metra nad wodę przy bardzo małym oporze. Pompuj (Shift, co ok. 0,8 s), żeby lecieć między falami — za wolno i skrzydło siada na wodzie. Wymaga rytmu i wyczucia; wywrotka bywa spektakularna.',
    length: 0.55,
    beam: 0.13,
    masts: 0,
    hasJib: false,
    engine: false,
    gunsPerSide: 0,
    minWindKnots: 0,
    planingKnots: 0,
    meta: 'lot na foilu, pompowanie Shift',
    stats: { speed: 4, agility: 4, toughness: 1, firepower: 0 },
    surf: 'foil',
  },
};

/** Surfers (surfboard, foil board): they paddle onto waves instead of sailing. */
export function isSurfer(spec: VesselSpec | undefined | null): boolean {
  return !!spec?.surf;
}

/** Aircraft (helicopter, floatplane, paragliders, balloon): they fly instead of floating. */
export function isAircraft(spec: VesselSpec | undefined | null): boolean {
  return !!spec?.air;
}

export const VESSEL_ORDER: VesselClass[] = [
  'sloop',
  'schooner',
  'omega',
  'windsurf',
  'kite',
  'jetski',
  'surfing',
  'foilsurfing',
  // Aircraft: the picker shows them as a group of their own (after the water craft).
  'helicopter',
  'floatplane',
  'paraglider',
  'paramotor',
  'balloon',
  'catamaran',
  'luxcat',
  'trimaran',
  'motoryacht',
  'iceboat_dn',
  'iceboat_duo',
  'iceboat_classic',
  'ice_windsurf',
  'ice_kite',
];

/** Sailing multihulls (catamarans, the trimaran): they fly a hull instead of heeling far. */
export function isMultihull(spec: VesselSpec): boolean {
  return (spec.hulls ?? 1) > 1;
}

/** True while a multihull's windward hull / float is clear of the water (server heel in degrees). */
export function hullFlying(spec: VesselSpec, heelDeg: number | undefined | null): boolean {
  return spec.flyHeelDeg !== undefined && Number.isFinite(heelDeg) && Math.abs(heelDeg as number) > spec.flyHeelDeg;
}

export function vesselOf(id: string | undefined | null): VesselSpec {
  return (id && (VESSELS as Record<string, VesselSpec>)[id]) || VESSELS.sloop;
}

/** The classes that sail in `season`, in picker order: ice craft in winter, the rest in summer. */
export function vesselsForSeason(season: Season): VesselSpec[] {
  const ice = season === 'winter';
  return VESSEL_ORDER.map((id) => VESSELS[id]).filter((v) => !!v.ice === ice);
}

/** Summer craft and their ice counterparts, as the server pairs them (VesselClass.forSeason; aircraft: the duo). */
const ON_ICE: Partial<Record<VesselClass, VesselClass>> = {
  schooner: 'iceboat_classic',
  luxcat: 'iceboat_classic',
  trimaran: 'iceboat_classic',
  motoryacht: 'iceboat_classic',
  omega: 'iceboat_dn',
  jetski: 'iceboat_dn',
  windsurf: 'ice_windsurf',
  kite: 'ice_kite',
  surfing: 'ice_windsurf',
  foilsurfing: 'ice_kite',
};
const ON_WATER: Partial<Record<VesselClass, VesselClass>> = {
  iceboat_dn: 'omega',
  iceboat_classic: 'schooner',
  ice_windsurf: 'windsurf',
  ice_kite: 'kite',
};

/** The craft a sailor of `id` takes out in `season`: itself when it belongs there, else its counterpart. */
export function vesselForSeason(id: VesselClass, season: Season): VesselClass {
  const ice = season === 'winter';
  if (!!VESSELS[id]?.ice === ice) {
    return id;
  }
  return ice ? ON_ICE[id] ?? 'iceboat_duo' : ON_WATER[id] ?? 'sloop';
}
