package com.sailboats.simulation.world;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;

/** Polish-sounding harbour names, drawn without repeats per lake. */
final class PlaceNames {

    private static final String[] NAMES = {
        "Mewia Zatoka", "Wilcza Przystań", "Rybacka Osada", "Bursztynowy Port", "Stara Keja",
        "Sosnowa Przystań", "Kamienny Brzeg", "Słoneczna Zatoka", "Czaplin", "Rybaki",
        "Łabędzia Keja", "Szuwarowo", "Wietrzne Kamienie", "Trzcinowa Przystań", "Kormoranowo",
        "Złota Plaża", "Cicha Zatoka", "Latarniany Cypel", "Dębowa Przystań", "Perkozy",
        "Węgorzewo Małe", "Szkwałowa Keja", "Brzozowy Port", "Mglisty Brzeg", "Żurawia Osada",
        "Sielawa", "Okoniowa Zatoka", "Bielik", "Wysoki Brzeg", "Piaskowa Przystań",
        "Rybitwa", "Kaczy Dołek", "Lipowa Keja", "Jesiotrowo", "Burzowa Zatoka", "Pod Sosnami"
    };

    private final List<String> pool;
    private int next;

    PlaceNames(long seed) {
        pool = new ArrayList<>(List.of(NAMES));
        Collections.shuffle(pool, new Random(seed ^ 0x5DEECE66DL));
    }

    String next() {
        String name = pool.get(next % pool.size());
        int round = next / pool.size();
        next++;
        return round == 0 ? name : name + " " + (round + 1);
    }
}
