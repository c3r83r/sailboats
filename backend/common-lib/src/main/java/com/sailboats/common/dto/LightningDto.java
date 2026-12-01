package com.sailboats.common.dto;

/** A lightning strike at (x, y), present only in the tick it happens. */
public record LightningDto(String id, double x, double y, double strength) {
}
