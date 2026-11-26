ARG NUSQLITE3_DIR="/usr/local/lib/nusqlite3"
ARG NUSQLITE3_PATH="${NUSQLITE3_DIR}/libnusqlite3.so"

### STAGE 0: Build client ###
FROM node:20-alpine AS build-client

WORKDIR /client
COPY /client /client
RUN npm ci && npm cache clean --force
RUN npm run generate

### STAGE 1: Build server ###
FROM node:20-alpine AS build-server

ARG NUSQLITE3_DIR
ARG TARGETPLATFORM

ENV NODE_ENV=production

RUN apk add --no-cache --update \
  curl \
  make \
  python3 \
  g++ \
  unzip

WORKDIR /server
COPY index.js package* /server
COPY /server /server/server

RUN case "$TARGETPLATFORM" in \
  "linux/amd64") \
  curl -L -o /tmp/library.zip "https://github.com/mikiher/nunicode-sqlite/releases/download/v1.2/libnusqlite3-linux-musl-x64.zip" ;; \
  "linux/arm64") \
  curl -L -o /tmp/library.zip "https://github.com/mikiher/nunicode-sqlite/releases/download/v1.2/libnusqlite3-linux-musl-arm64.zip" ;; \
  *) echo "Unsupported platform: $TARGETPLATFORM" && exit 1 ;; \
  esac && \
  unzip /tmp/library.zip -d $NUSQLITE3_DIR && \
  rm /tmp/library.zip

# kepubify (epub -> Kobo kepub conversion for "Download for Kobo"), pinned + checksum-verified
ARG KEPUBIFY_VERSION=v4.0.4
RUN case "$TARGETPLATFORM" in \
  "linux/amd64") KEPUBIFY_ASSET="kepubify-linux-64bit"; KEPUBIFY_SHA256="37d7628d26c5c906f607f24b36f781f306075e7073a6fe7820a751bb60431fc5" ;; \
  "linux/arm64") KEPUBIFY_ASSET="kepubify-linux-arm64"; KEPUBIFY_SHA256="5a15b8f6f6a96216c69330601bca29638cfee50f7bf48712795cff88ae2d03a3" ;; \
  *) echo "Unsupported platform: $TARGETPLATFORM" && exit 1 ;; \
  esac && \
  curl -fL -o /usr/local/bin/kepubify "https://github.com/pgaskin/kepubify/releases/download/${KEPUBIFY_VERSION}/${KEPUBIFY_ASSET}" && \
  echo "${KEPUBIFY_SHA256}  /usr/local/bin/kepubify" | sha256sum -c - && \
  chmod 755 /usr/local/bin/kepubify

RUN npm ci --only=production

### STAGE 2: Create minimal runtime image ###
FROM node:20-alpine

ARG NUSQLITE3_DIR
ARG NUSQLITE3_PATH

# Install only runtime dependencies
RUN apk add --no-cache --update \
  tzdata \
  ffmpeg \
  tini

WORKDIR /app

# Copy compiled frontend and server from build stages
COPY --from=build-client /client/dist /app/client/dist
COPY --from=build-server /server /app
COPY --from=build-server ${NUSQLITE3_PATH} ${NUSQLITE3_PATH}
COPY --from=build-server /usr/local/bin/kepubify /usr/local/bin/kepubify

EXPOSE 80

ENV PORT=80
ENV NODE_ENV=production
ENV CONFIG_PATH="/config"
ENV METADATA_PATH="/metadata"
ENV SOURCE="docker"
ENV NUSQLITE3_DIR=${NUSQLITE3_DIR}
ENV NUSQLITE3_PATH=${NUSQLITE3_PATH}

ENTRYPOINT ["tini", "--"]
CMD ["node", "index.js"]
