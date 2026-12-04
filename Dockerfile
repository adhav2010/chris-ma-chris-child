FROM node:20-slim

# Install Python 3 + venv for optional instagrapi Instagram DM delivery
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-venv \
    python3-pip \
  && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /opt/venv \
  && /opt/venv/bin/pip install --no-cache-dir --upgrade pip \
  && /opt/venv/bin/pip install --no-cache-dir instagrapi>=2.0.0

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV PORT=3000
ENV IG_PYTHON_BIN=/opt/venv/bin/python

EXPOSE 3000

CMD ["npm", "start"]
