# One image for all services. docker-compose picks the service with SERVICE=...
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY shared ./shared
COPY services ./services
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
USER node
ENV SERVICE=gateway
CMD ["sh", "-c", "node dist/services/${SERVICE}/server.js"]
