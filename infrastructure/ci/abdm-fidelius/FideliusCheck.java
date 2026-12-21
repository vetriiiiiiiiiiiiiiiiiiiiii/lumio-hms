// Cross-checks Lumio's ABDM data encryption against BouncyCastle, done the way NHA's own sample
// HIU/HIP code does it (github.com/NHA-ABDM/ABDM-wrapper: CipherKeyManager, DecryptionManager,
// EncryptionService). Run by CI only; see .github/workflows/ci.yml (abdm-fidelius job).
//
//   java FideliusCheck keygen <out>                 writes an HIU key: raw public point, d, nonce
//   java FideliusCheck decrypt <hiu> <push> <plain>  decrypts Lumio's push and compares
//   java FideliusCheck encrypt <hip-key> <plain> <out> encrypts for Lumio (the reverse direction)
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import java.util.Base64;
import java.util.Properties;
import javax.crypto.KeyAgreement;
import org.bouncycastle.asn1.x9.X9ECParameters;
import org.bouncycastle.crypto.digests.SHA256Digest;
import org.bouncycastle.crypto.ec.CustomNamedCurves;
import org.bouncycastle.crypto.engines.AESEngine;
import org.bouncycastle.crypto.generators.HKDFBytesGenerator;
import org.bouncycastle.crypto.modes.GCMBlockCipher;
import org.bouncycastle.crypto.params.AEADParameters;
import org.bouncycastle.crypto.params.HKDFParameters;
import org.bouncycastle.crypto.params.KeyParameter;
import org.bouncycastle.jce.interfaces.ECPrivateKey;
import org.bouncycastle.jce.interfaces.ECPublicKey;
import org.bouncycastle.jce.provider.BouncyCastleProvider;
import org.bouncycastle.jce.spec.ECParameterSpec;
import org.bouncycastle.jce.spec.ECPrivateKeySpec;
import org.bouncycastle.jce.spec.ECPublicKeySpec;

public class FideliusCheck {
  static final X9ECParameters X9 = CustomNamedCurves.getByName("curve25519");
  static final ECParameterSpec SPEC = new ECParameterSpec(X9.getCurve(), X9.getG(), X9.getN(), X9.getH(), X9.getSeed());
  static final Base64.Encoder B64 = Base64.getEncoder();
  static final Base64.Decoder D64 = Base64.getDecoder();

  public static void main(String[] a) throws Exception {
    Security.addProvider(new BouncyCastleProvider());
    switch (a[0]) {
      case "keygen" -> {
        KeyPairGenerator g = KeyPairGenerator.getInstance("ECDH", "BC");
        g.initialize(SPEC, new SecureRandom());
        KeyPair kp = g.generateKeyPair();
        Properties p = new Properties();
        p.setProperty("publicKey", B64.encodeToString(((ECPublicKey) kp.getPublic()).getQ().getEncoded(false)));
        p.setProperty("privateKey", B64.encodeToString(((ECPrivateKey) kp.getPrivate()).getD().toByteArray()));
        p.setProperty("nonce", nonce());
        store(p, a[1]);
      }
      case "decrypt" -> {
        Properties hiu = load(a[1]), push = load(a[2]);
        PublicKey sender = KeyFactory.getInstance("ECDH", "BC").generatePublic(new X509EncodedKeySpec(D64.decode(push.getProperty("keyValue"))));
        byte[] secret = ecdh(priv(hiu.getProperty("privateKey")), sender);
        String plain = new String(gcm(false, D64.decode(push.getProperty("content")), secret, push.getProperty("nonce"), hiu.getProperty("nonce")), StandardCharsets.UTF_8);
        String expected = Files.readString(Path.of(a[3]), StandardCharsets.UTF_8);
        if (!plain.equals(expected)) throw new IllegalStateException("decrypted text differs from what Lumio encrypted");
        System.out.println("BouncyCastle decrypted Lumio's push: OK (" + plain.length() + " chars)");
      }
      case "encrypt" -> {
        Properties hip = load(a[1]);
        KeyPairGenerator g = KeyPairGenerator.getInstance("ECDH", "BC");
        g.initialize(SPEC, new SecureRandom());
        KeyPair kp = g.generateKeyPair();
        String n = nonce();
        PublicKey hipPub = KeyFactory.getInstance("ECDH", "BC").generatePublic(new ECPublicKeySpec(SPEC.getCurve().decodePoint(D64.decode(hip.getProperty("publicKey"))), SPEC));
        byte[] secret = ecdh(kp.getPrivate(), hipPub);
        byte[] ct = gcm(true, Files.readString(Path.of(a[2]), StandardCharsets.UTF_8).getBytes(StandardCharsets.UTF_8), secret, n, hip.getProperty("nonce"));
        Properties out = new Properties();
        out.setProperty("keyValue", B64.encodeToString(((ECPublicKey) kp.getPublic()).getEncoded()));
        out.setProperty("nonce", n);
        out.setProperty("content", B64.encodeToString(ct));
        store(out, a[3]);
      }
      default -> throw new IllegalArgumentException(a[0]);
    }
  }

  static String nonce() {
    byte[] b = new byte[32];
    new SecureRandom().nextBytes(b);
    return B64.encodeToString(b);
  }

  static PrivateKey priv(String d) throws Exception {
    return KeyFactory.getInstance("ECDH", "BC").generatePrivate(new ECPrivateKeySpec(new BigInteger(D64.decode(d)), SPEC));
  }

  static byte[] ecdh(PrivateKey k, PublicKey p) throws Exception {
    KeyAgreement ka = KeyAgreement.getInstance("ECDH", "BC");
    ka.init(k);
    ka.doPhase(p, true);
    return ka.generateSecret();
  }

  static byte[] gcm(boolean encrypt, byte[] in, byte[] secret, String senderNonce, String receiverNonce) throws Exception {
    byte[] s = D64.decode(senderNonce), r = D64.decode(receiverNonce), x = new byte[s.length];
    for (int i = 0; i < s.length; i++) x[i] = (byte) (s[i] ^ r[i % r.length]);
    HKDFBytesGenerator h = new HKDFBytesGenerator(new SHA256Digest());
    h.init(new HKDFParameters(secret, Arrays.copyOfRange(x, 0, 20), null));
    byte[] key = new byte[32];
    h.generateBytes(key, 0, 32);
    GCMBlockCipher c = new GCMBlockCipher(new AESEngine());
    c.init(encrypt, new AEADParameters(new KeyParameter(key), 128, Arrays.copyOfRange(x, x.length - 12, x.length), null));
    byte[] out = new byte[c.getOutputSize(in.length)];
    int n = c.processBytes(in, 0, in.length, out, 0);
    c.doFinal(out, n);
    return out;
  }

  static Properties load(String f) throws Exception {
    Properties p = new Properties();
    try (var r = Files.newBufferedReader(Path.of(f))) { p.load(r); }
    return p;
  }

  static void store(Properties p, String f) throws Exception {
    try (var w = Files.newBufferedWriter(Path.of(f))) { p.store(w, null); }
  }
}
