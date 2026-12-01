package com.sailboats.simulation.world;

import java.util.Random;

/**
 * Seeded 2D gradient ("improved Perlin") noise with fractal Brownian motion.
 * Deterministic for a given seed, so every lake rebuilds identically.
 */
public final class Noise2D {

    private static final double[] GRAD_X = {1, -1, 1, -1, 1, -1, 0, 0, 0.7071, -0.7071, 0.7071, -0.7071};
    private static final double[] GRAD_Y = {0, 0, 1, 1, -1, -1, 1, -1, 0.7071, 0.7071, -0.7071, -0.7071};

    private final int[] perm = new int[512];

    public Noise2D(long seed) {
        int[] p = new int[256];
        for (int i = 0; i < 256; i++) {
            p[i] = i;
        }
        Random rng = new Random(seed);
        for (int i = 255; i > 0; i--) {
            int j = rng.nextInt(i + 1);
            int t = p[i];
            p[i] = p[j];
            p[j] = t;
        }
        for (int i = 0; i < 512; i++) {
            perm[i] = p[i & 255];
        }
    }

    /** Gradient noise in roughly [-1, 1]. */
    public double noise(double x, double y) {
        int xi = (int) Math.floor(x);
        int yi = (int) Math.floor(y);
        double xf = x - xi;
        double yf = y - yi;
        int x0 = xi & 255;
        int y0 = yi & 255;
        double u = fade(xf);
        double v = fade(yf);
        double n00 = grad(perm[perm[x0] + y0], xf, yf);
        double n10 = grad(perm[perm[x0 + 1] + y0], xf - 1, yf);
        double n01 = grad(perm[perm[x0] + y0 + 1], xf, yf - 1);
        double n11 = grad(perm[perm[x0 + 1] + y0 + 1], xf - 1, yf - 1);
        double nx0 = n00 + u * (n10 - n00);
        double nx1 = n01 + u * (n11 - n01);
        return (nx0 + v * (nx1 - nx0)) * 1.4142;
    }

    /** Fractal sum of {@code octaves} noise layers, normalised to roughly [-1, 1]. */
    public double fbm(double x, double y, int octaves, double lacunarity, double gain) {
        double sum = 0;
        double amp = 1;
        double norm = 0;
        double freq = 1;
        for (int i = 0; i < octaves; i++) {
            sum += amp * noise(x * freq + i * 17.31, y * freq - i * 9.73);
            norm += amp;
            amp *= gain;
            freq *= lacunarity;
        }
        return sum / norm;
    }

    private static double fade(double t) {
        return t * t * t * (t * (t * 6 - 15) + 10);
    }

    private static double grad(int hash, double x, double y) {
        int h = hash % 12;
        return GRAD_X[h] * x + GRAD_Y[h] * y;
    }
}
