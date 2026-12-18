FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev
COPY . .
# tsx is a devDependency in this prototype; install it for runtime simplicity.
RUN npm install --no-save tsx
ENV PORT=3000
EXPOSE 3000
CMD ["npx", "tsx", "src/http.ts"]
