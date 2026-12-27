const algorithm = { name: "RSA-OAEP", hash: "SHA-256" };

export async function deviceKeys() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    false,
    ["encrypt", "decrypt"],
  );
  return { publicKey: await crypto.subtle.exportKey("spki", publicKey), privateKey };
}

export async function sealSession(publicKey: ArrayBuffer, token: string) {
  return crypto.subtle.encrypt(
    algorithm,
    await crypto.subtle.importKey("spki", publicKey, algorithm, false, ["encrypt"]),
    new TextEncoder().encode(token),
  );
}

export async function openSession(privateKey: CryptoKey, sealed: ArrayBuffer) {
  return new TextDecoder().decode(await crypto.subtle.decrypt(algorithm, privateKey, sealed));
}
