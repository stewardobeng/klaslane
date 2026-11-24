FROM golang:1.24-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
RUN CGO_ENABLED=0 go test -trimpath ./... && CGO_ENABLED=0 go build -trimpath -o /capture .
FROM alpine:3.22
RUN adduser -D -u 10001 recorder
COPY --from=build /capture /usr/local/bin/capture
USER recorder
ENTRYPOINT ["/usr/local/bin/capture"]
