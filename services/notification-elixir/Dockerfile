FROM elixir:1.18-otp-27 AS build
ENV MIX_ENV=prod
WORKDIR /app
RUN mix local.hex --force && mix local.rebar --force
COPY mix.exs mix.lock* ./
RUN mix deps.get --only prod && mix deps.compile
COPY lib ./lib
RUN mix release

FROM elixir:1.18-otp-27
COPY --from=build /app/_build/prod/rel/notification /app
CMD ["/app/bin/notification", "start"]
