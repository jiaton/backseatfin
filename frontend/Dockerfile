FROM node:22-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run check:api && npm run lint && npm run test && npm run build

FROM nginx:alpine

COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/nginx.conf
# The stock image's entrypoint fills ${EMBY_URL} into templates/*.template → conf.d/.
COPY templates /etc/nginx/templates
RUN rm -f /etc/nginx/conf.d/default.conf
# /privacy and /terms: kept out of the web root, which the car host serves too. The
# entrypoint fills in BSF_OPERATOR_NAME and BSF_OPERATOR_CONTACT at each start.
COPY docker/30-legal-pages.sh /docker-entrypoint.d/
RUN mkdir /usr/share/nginx/legal-src \
  && mv /usr/share/nginx/html/privacy.html /usr/share/nginx/html/terms.html /usr/share/nginx/legal-src/ \
  && /docker-entrypoint.d/30-legal-pages.sh \
  && test -s /usr/share/nginx/legal/privacy.html && test -s /usr/share/nginx/legal/terms.html

# 80: the admin site. 8080: the car host (Emby + the car player).
EXPOSE 80 8080
