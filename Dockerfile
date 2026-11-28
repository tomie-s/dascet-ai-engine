FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:26-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# The demo page, served by the app at / (see src/app.ts).
COPY public ./public
USER node
EXPOSE 3000
# Run node directly (not npm start) so SIGTERM reaches the app for graceful shutdown.
CMD ["node", "dist/server.js"]
