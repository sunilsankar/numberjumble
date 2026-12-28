# syntax=docker/dockerfile:1
FROM rust:1.100.1-slim-bookworm AS builder
WORKDIR /app

COPY Cargo.toml ./
COPY src ./src
COPY public ./public

RUN cargo build --release

FROM debian:bookworm-slim AS runtime
RUN useradd --system --create-home --uid 10001 appuser
WORKDIR /app
RUN mkdir -p /app/logs && chown -R appuser:appuser /app

COPY --from=builder /app/target/release/number-jumble-server /usr/local/bin/number-jumble-server

USER appuser
ENV HOST=0.0.0.0
ENV PORT=8080
EXPOSE 8080

CMD ["/usr/local/bin/number-jumble-server"]
