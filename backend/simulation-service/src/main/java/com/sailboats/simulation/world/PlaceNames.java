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

    // More names for the mega / giga lakes, which have up to 30 harbours.
    private static final String[] MORE_NAMES = {
        "Sokola Przystań", "Jodłowa Zatoka", "Bobrowa Keja", "Wydmowo", "Zielony Cypel",
        "Modrzewiowa Keja", "Wrzosowa Zatoka", "Żeglarska Osada", "Ostoja", "Pod Latarnią",
        "Srebrna Zatoka", "Wiklinowa Przystań", "Jeżynowa Keja", "Sitowie", "Leszczynowa Zatoka",
        "Sztormowa Przystań", "Tatarakowo", "Wierzbowa Keja", "Grzywacz", "Złoty Brzeg",
        "Rybna Keja", "Pod Wydmą", "Muszelka", "Jaskółcza Przystań", "Olchowy Brzeg"
    };

    private final List<String> pool;
    private int next;

    PlaceNames(long seed) {
        this(seed, false);
    }

    /** {@code more}: also draw from the longer list (archipelago lakes). */
    PlaceNames(long seed, boolean more) {
        pool = new ArrayList<>(List.of(NAMES));
        if (more) {
            pool.addAll(List.of(MORE_NAMES));
        }
        Collections.shuffle(pool, new Random(seed ^ 0x5DEECE66DL));
    }

    String next() {
        String name = pool.get(next % pool.size());
        int round = next / pool.size();
        next++;
        return round == 0 ? name : name + " " + (round + 1);
    }
}
