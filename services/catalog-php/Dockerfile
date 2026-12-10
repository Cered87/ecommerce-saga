FROM composer:2 AS deps
WORKDIR /app
COPY composer.json composer.lock ./
RUN composer install --no-dev --no-interaction --ignore-platform-reqs --optimize-autoloader

FROM php:8.3-cli
RUN apt-get update && apt-get install -y --no-install-recommends libpq-dev \
 && docker-php-ext-install pdo_pgsql sockets bcmath \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=deps /app/vendor ./vendor
COPY src ./src
COPY public ./public
COPY bin ./bin
EXPOSE 8000
# API HTTP. El consumidor de eventos corre como otro contenedor: php bin/consumer.php
# (en producción, la API iría detrás de php-fpm + nginx en vez del servidor embebido).
CMD ["php", "-S", "0.0.0.0:8000", "public/index.php"]
