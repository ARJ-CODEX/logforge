// Normalize packaged permissions so normal users can run the installed app.
// Build hosts with a restrictive umask (e.g. 0007) otherwise ship 2770/660
// directories under /opt/<App>, causing "Permission denied" for non-root users.
const fs = require('fs');
const path = require('path');
function walk(dir) {
  fs.chmodSync(dir, 0o755);
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.isFile()) {
      const exec = (fs.statSync(p).mode & 0o111) !== 0;
      fs.chmodSync(p, exec ? 0o755 : 0o644);
    }
  }
}
exports.default = async (context) => { walk(context.appOutDir); };
