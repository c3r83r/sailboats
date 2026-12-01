# syntax=docker/dockerfile:1
# Multi-stage build for any backend service in the Maven reactor.
# Pick the service with: --build-arg SERVICE=simulation-service|auth-service

# ---- Stage 1: build the selected service (and the modules it depends on) ----
FROM maven:3.9-eclipse-temurin-21 AS build
ARG SERVICE
WORKDIR /workspace

# Copy the whole reactor (.dockerignore keeps target/ out), so a new module can
# never be forgotten here. The local Maven repository lives in a BuildKit cache
# mount: dependencies are downloaded once and reused by every image and rebuild.
COPY . .
RUN --mount=type=cache,target=/root/.m2 \
    test -n "$SERVICE" || { echo "Set --build-arg SERVICE=<module>"; exit 1; }; \
    mvn -B -q -DskipTests -pl "$SERVICE" -am package

# ---- Stage 2: slim runtime image with only the selected service jar ----
FROM eclipse-temurin:21-jre AS runtime
ARG SERVICE
WORKDIR /app

# Run as a non-root user (least privilege).
RUN groupadd --system app && useradd --system --gid app app
COPY --from=build /workspace/${SERVICE}/target/${SERVICE}-*.jar app.jar
RUN chown -R app:app /app
USER app

# Heap is sized from the container memory limit (mem_limit in compose), and the
# JVM exits on OOM so `restart: unless-stopped` brings up a clean instance.
ENV JAVA_OPTS="-XX:MaxRAMPercentage=70.0 -XX:+ExitOnOutOfMemoryError"
# `exec` makes java PID 1 so it receives SIGTERM and shuts down gracefully.
ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar /app/app.jar"]
