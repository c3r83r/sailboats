package com.sailboats.common.dto;

import java.util.List;

/** A marked channel between two ports ({@code from}/{@code to} are port ids). */
public record WaterwayDto(String id, String from, String to, List<PointDto> points, List<WaterwayMarkDto> marks) {
}
