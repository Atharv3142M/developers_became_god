# The MCP server and the read API. Build from the repository root:
#   docker build -f deploy/Dockerfile -t dbg-host .
# Node.js runs the TypeScript directly, so there is nothing to install or compile.
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400

WORKDIR /app
COPY package.json LICENSE THIRD_PARTY_NOTICES.md ./
COPY src ./src
COPY demo ./demo
# A new volume gets the owner of the folder it covers.
RUN mkdir /data && chown node:node /data

USER node
ENV NODE_ENV=production
CMD ["node", "src/mcp/serve.ts"]
