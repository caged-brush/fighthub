import test from "node:test";
import assert from "node:assert/strict";
import { ownedClipPath, videoExtension, uploadFilename, createRateLimiter, matchesMediaHeader } from "../middleware/security.js";

const owner = "03a63ef5-f3ad-45c7-a607-4f85c2728926";
const other = "e432317c-1b6a-49fa-a953-fbda4d8055d1";
const clip = "1c4e5520-0b08-4d1c-a9a8-ea8cbf98db3f";

test("only a correctly shaped path belonging to the authenticated user is accepted", () => {
  assert.equal(ownedClipPath(owner, `${owner}/${clip}.mp4`), true);
  for (const path of [`${other}/${clip}.mp4`, `${owner}/../${clip}.mp4`, `${owner}/${clip}.mp4/extra`, `${owner}/${clip}.html`, `${owner}/%2e%2e`, `${owner}/${clip}.constructor`, null]) {
    assert.equal(ownedClipPath(owner, path), false);
  }
});

test("video types require an allowed extension and matching MIME type", () => {
  assert.equal(videoExtension(".MOV", "video/quicktime"), "mov");
  assert.equal(videoExtension("mp4", "video/mp4"), "mp4");
  for (const inputs of [["mp4", "text/html"], ["../mp4", "video/mp4"], ["constructor", "video/mp4"], [null, "video/mp4"]]) {
    assert.equal(videoExtension(...inputs), null);
  }
});

test("upload filenames are randomized and only use allowed extensions", () => {
  const first = uploadFilename("image/png");
  assert.match(first, /^[a-f0-9-]+\.png$/);
  assert.notEqual(first, uploadFilename("image/png"));
  assert.equal(uploadFilename("text/html"), null);
  assert.equal(uploadFilename("__proto__"), null);
});

test("rate limiter limits each key and resets after the window", () => {
  let now = 0;
  const limiter = createRateLimiter({ limit: 2, windowMs: 1000, now: () => now });
  function hit(ip) {
    let result = 200;
    const res = { set() {}, status(code) { result = code; return this; }, json() {} };
    limiter({ ip }, res, () => {});
    return result;
  }
  assert.equal(hit("a"), 200);
  assert.equal(hit("a"), 200);
  assert.equal(hit("a"), 429);
  assert.equal(hit("b"), 200);
  now = 1000;
  assert.equal(hit("a"), 200);
});

test("rate limiter stays bounded when presented with too many distinct keys", () => {
  let now = 0;
  const limiter = createRateLimiter({ limit: 5, windowMs: 1000, maxKeys: 1, now: () => now });
  function hit(ip) {
    let result = 200;
    const res = { set() {}, status(code) { result = code; return this; }, json() {} };
    limiter({ ip }, res, () => {});
    return result;
  }
  assert.equal(hit("a"), 200);
  assert.equal(hit("b"), 429);
  now = 1000;
  assert.equal(hit("b"), 200);
});

test("disk upload signature validation rejects mislabeled content", () => {
  assert.equal(matchesMediaHeader(Buffer.from([255, 216, 255, 1]), "image/jpeg"), true);
  assert.equal(matchesMediaHeader(Buffer.from("<html>"), "image/jpeg"), false);
  assert.equal(matchesMediaHeader(Buffer.from("0000ftypisom"), "video/mp4"), true);
  assert.equal(matchesMediaHeader(Buffer.from("0000ftypisom"), "image/heic"), false);
});
