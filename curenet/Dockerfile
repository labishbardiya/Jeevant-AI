FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 poppler-utils tesseract-ocr tesseract-ocr-eng ca-certificates && rm -r /var/lib/apt/lists/*
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci --omit=dev --ignore-scripts && mkdir uploads && chown node:node uploads
COPY backend/src ./src
COPY backend/scripts/record-payment.js ./scripts/
COPY backend/public ./public
COPY pilot/index.html pilot/server.py pilot/workspace.js /app/pilot/
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
USER node
EXPOSE 3000
CMD ["node","src/server.js"]
