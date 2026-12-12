package app.magnethub.unofficial;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * 更新 zip の安全な展開（Android 依存なし。JUnit で検証する）。
 * 展開先の外へ出る名前（../ や絶対パス、\ 区切り）・件数や容量の上限超えは、1つでもあれば全体を失敗にする。
 */
public final class SafeZip {
    private SafeZip() {}

    public static final int MAX_ENTRIES = 5000;
    public static final long MAX_TOTAL_BYTES = 256L * 1024 * 1024;
    public static final long MAX_ENTRY_BYTES = 128L * 1024 * 1024;

    public static final class ZipRejected extends IOException {
        public ZipRejected(String code) { super(code); }
    }

    /** zip 内の名前として受け付けるか（相対・前進のみ・制御文字なし）。 */
    public static boolean nameOk(String name) {
        if (name == null || name.isEmpty() || name.length() > 400) return false;
        if (name.startsWith("/") || name.contains("\\") || name.contains(":")) return false;
        for (int i = 0; i < name.length(); i++) if (name.charAt(i) < 0x20) return false;
        for (String part : name.split("/")) if (part.equals("..") || part.equals(".")) return false;
        return true;
    }

    /** 展開して書き出したファイル数を返す。destDir は空の新しいフォルダであること。 */
    public static int extract(InputStream zip, File destDir) throws IOException {
        String root = destDir.getCanonicalPath() + File.separator;
        int count = 0, entries = 0;
        long total = 0;
        byte[] buf = new byte[65536];
        try (ZipInputStream zin = new ZipInputStream(zip)) {
            ZipEntry e;
            while ((e = zin.getNextEntry()) != null) {
                if (++entries > MAX_ENTRIES) throw new ZipRejected("too-many");
                String name = e.getName();
                if (!nameOk(name)) throw new ZipRejected("name");
                File out = new File(destDir, name);
                if (!out.getCanonicalPath().startsWith(root)) throw new ZipRejected("name");
                if (e.isDirectory()) {
                    if (!out.isDirectory() && !out.mkdirs()) throw new IOException("mkdir");
                    continue;
                }
                File parent = out.getParentFile();
                if (parent != null && !parent.isDirectory() && !parent.mkdirs()) throw new IOException("mkdir");
                long size = 0;
                try (OutputStream os = new FileOutputStream(out)) {
                    int n;
                    while ((n = zin.read(buf)) > 0) {
                        size += n;
                        total += n;
                        if (size > MAX_ENTRY_BYTES || total > MAX_TOTAL_BYTES) throw new ZipRejected("too-large");
                        os.write(buf, 0, n);
                    }
                }
                count++;
            }
        }
        return count;
    }

    public static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.isDirectory() ? f.listFiles() : null;
        if (kids != null) for (File k : kids) deleteRecursive(k);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
