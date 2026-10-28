http:
  routers:
    tetatet-http:
      rule: Host(`chat.tetatet.example`)
      entryPoints: [http]
      middlewares: [tetatet-to-https]
      service: tetatet-edge
    tetatet:
      rule: Host(`chat.tetatet.example`)
      entryPoints: [https]
      middlewares: [tetatet-cf-only]
      service: tetatet-edge
      tls:
        certResolver: letsencrypt
  middlewares:
    tetatet-to-https:
      redirectScheme: { scheme: https, permanent: true }
    tetatet-cf-only:
      ipAllowList:
        sourceRange:
@@RANGES@@
  services:
    tetatet-edge:
      loadBalancer:
        servers:
          - url: http://tetatet-edge:8080
tcp:
  routers:
    tetatet-turn:
      rule: HostSNI(`turn.tetatet.example`)
      entryPoints: [https]
      service: tetatet-turn
      tls:
        passthrough: true
  services:
    tetatet-turn:
      loadBalancer:
        servers:
          - address: host.docker.internal:5349
