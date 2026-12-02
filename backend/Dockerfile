# syntax=docker/dockerfile:1
# Multi-stage build for any backend service in the Maven reactor.
# Pick the service with: --build-arg SERVICE=simulation-service|auth-service

# ---- Stage 1: build the selected service (and the modules it depends on) ----
FROM maven:3.9-eclipse-temurin-21 AS build
ARG SERVICE
WORKDIR /workspace

# The local Maven repository lives in an image layer, not in a BuildKit cache
# mount: CI runners do not keep cache mounts, so every build used to download
# all of its dependencies from Maven Central, three images at once, and now
# and then got "429 Too Many Requests". First the POMs alone (every module's:
# the parent lists them all) and a build of an empty class per module (so the
# compiler runs and fetches its annotation processors, Lombok) that downloads
# the dependencies and plugins; that layer comes back from the build cache
# until a POM changes. Only the second step runs again for a change in the code.
ENV MAVEN_REPO=/opt/m2
# A cold cache (a POM changed) still downloads: retry a rate limit patiently.
ENV MAVEN_RETRY="-Daether.connector.http.retryHandler.count=6 -Daether.connector.http.retryHandler.interval=10000"
COPY pom.xml ./
COPY common-lib/pom.xml common-lib/
COPY simulation-service/pom.xml simulation-service/
COPY auth-service/pom.xml auth-service/
COPY weather-service/pom.xml weather-service/
COPY fleet-service/pom.xml fleet-service/
COPY telemetry-service/pom.xml telemetry-service/
RUN test -n "$SERVICE" || { echo "Set --build-arg SERVICE=<module>"; exit 1; }; \
    for pom in */pom.xml; do \
        m="${pom%/pom.xml}"; \
        mkdir -p "$m/src/main/java" "$m/src/test/java"; \
        echo 'class DepsWarmup {}' > "$m/src/main/java/DepsWarmup.java"; \
        echo 'class DepsWarmupTest {}' > "$m/src/test/java/DepsWarmupTest.java"; \
    done; \
    mvn -B -q $MAVEN_RETRY -Dmaven.repo.local=$MAVEN_REPO -pl "$SERVICE" -am \
        -DskipTests -Dspring-boot.repackage.skip=true package \
    && rm -rf */src */target

# Copy the whole reactor (.dockerignore keeps target/ out), so a new module can
# never be forgotten here, and build it against the repository above.
COPY . .
RUN mvn -B -q $MAVEN_RETRY -Dmaven.repo.local=$MAVEN_REPO -pl "$SERVICE" -am -DskipTests package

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
