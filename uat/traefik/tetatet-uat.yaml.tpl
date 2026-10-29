http:
  routers:
    tetatet-uat-http:
      rule: Host(`uat.tetatet.example`)
      entryPoints: [http]
      middlewares: [tetatet-uat-to-https]
      service: tetatet-uat-edge
    tetatet-uat:
      rule: Host(`uat.tetatet.example`)
      entryPoints: [https]
      middlewares: [tetatet-uat-cf-only, tetatet-uat-noindex]
      service: tetatet-uat-edge
      tls:
        certResolver: letsencrypt
  middlewares:
    tetatet-uat-to-https:
      redirectScheme: { scheme: https, permanent: true }
    tetatet-uat-noindex:
      headers:
        customResponseHeaders:
          X-Robots-Tag: "noindex, nofollow"
    tetatet-uat-cf-only:
      ipAllowList:
        sourceRange:
@@RANGES@@
  services:
    tetatet-uat-edge:
      loadBalancer:
        servers:
          - url: http://tetatet-uat-edge:8080
