# The Collector for Railway (`benchdog deploy railway`). Railway has no config file mount, so the
# Collector reads its config from the variable BENCHDOG_COLLECTOR_CONFIG. Keep the image the same
# as docker-compose.yml.
FROM otel/opentelemetry-collector-contrib:0.165.0
CMD ["--config=env:BENCHDOG_COLLECTOR_CONFIG"]
