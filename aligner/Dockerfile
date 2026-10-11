# bookfire-aligner: aligns an audiobook with its EPUB using Storyteller's
# CTC aligner (@storyteller-platform/align) and hands Bookfire a sync map.
# trixie: the aligner calls ffprobe -output_format, which bookworm's ffmpeg 5.1 lacks
FROM node:24-trixie-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg unzip ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
# Install scripts stay off: onnxruntime-node bundles its CPU runtime, the
# scripts only fetch optional CUDA providers.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY src ./src

# ghost-story caches the MMS model under $HOME/.local/share/ghost-story
ENV HOME=/data \
    NODE_ENV=production \
    PORT=8790 \
    READALONG_DIR=/readalong
RUN mkdir -p /data /readalong && chown node:node /data /readalong
VOLUME ["/data"]

USER node
EXPOSE 8790
CMD ["node", "src/server.js"]
