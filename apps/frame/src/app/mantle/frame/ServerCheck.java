package app.mantle.frame;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * Asks a server whether it is a mantle server before the WebView loads it. GET /pair must answer 200 HTML
 * with the pairing page's markers (ServerAddress.looksLikeMantle). The request carries no cookies, so it is
 * never redirected to sign-in. Blocking: call it off the UI thread.
 */
final class ServerCheck {
  static final int OK = 0;
  static final int UNREACHABLE = 1;
  static final int NOT_MANTLE = 2;

  private static final int CONNECT_MS = 6000;
  private static final int READ_MS = 8000;
  private static final int MAX_BYTES = 256 * 1024;

  private ServerCheck() {}

  static int run(ServerAddress server) {
    HttpURLConnection connection = null;
    try {
      connection = (HttpURLConnection) new URL(server.pairUrl()).openConnection();
      connection.setConnectTimeout(CONNECT_MS);
      connection.setReadTimeout(READ_MS);
      connection.setInstanceFollowRedirects(false);
      connection.setUseCaches(false);
      connection.setRequestProperty("Accept", "text/html");
      int status = connection.getResponseCode();
      // A 5xx is a server that is there but down: the same message as no answer at all.
      if (status >= 500) return UNREACHABLE;
      if (status != HttpURLConnection.HTTP_OK) return NOT_MANTLE;
      String type = connection.getContentType();
      if (type == null || !type.toLowerCase(Locale.ROOT).startsWith("text/html")) return NOT_MANTLE;
      String body = read(connection.getInputStream());
      return ServerAddress.looksLikeMantle(body) ? OK : NOT_MANTLE;
    } catch (IOException e) {
      return UNREACHABLE;
    } finally {
      if (connection != null) connection.disconnect();
    }
  }

  private static String read(InputStream in) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    try {
      byte[] buffer = new byte[8192];
      int n;
      while (out.size() < MAX_BYTES && (n = in.read(buffer)) != -1) out.write(buffer, 0, n);
    } finally {
      in.close();
    }
    return new String(out.toByteArray(), StandardCharsets.UTF_8);
  }
}
