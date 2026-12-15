import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';

// Synthetic solid teal frames. Generated once with FFmpeg 7.1.1.
// ffmpeg -v error -f lavfi -i color=c=teal:s=64x48:r=15:d=3 -an -c:v libx264 -threads 1 -tune zerolatency -pix_fmt yuv420p -movflags +faststart desktop.mp4
// Stored as deflateSync(readFileSync('desktop.mp4')).toString('base64') so tests need no media tools.
export const movie = inflateSync(Buffer.from(`
eJzVVE+IW0UYn2R361JrqWVNPOxhtHtRN9k3L2m6G33gspbmoFQEi4ISJm/m7Xvk/duZSTbpRREPHgRhEQ/JwWNRpGAR9KIW
FHTtRT250osepCoo9CA92MZv3iYkzcOyhx50eDPfN9/8vj/zfd88hBB2VDf2ZBQglEWawjRp2yZBXCYIzVwNoqiNEPKDtsvQ
bWPmGkL3foIySH/jkbkdNb1/Et1xZMHuPUrQJvAvqWbicyZtDfxOj4P41YuRbJc4UxLoIvelGmsM7Sa62VcC5lFgcMCm7/4E
zI/Q818mm4LLfDE6aXuMTyLPwT6q0ZD5XGOyjwZe6ACz0A4So5NhLrH9s0UmuDNxjSMt4eN9PvObVA0f+M+kkmwCc1EX7V9S
oS9uoBrQ2gjxwNOAr5AiWSsSg2Dfa3TMSnlC48HBANYyoDYyDB0e/ITym0A/uDT/Vxbrmuhl5rufn9rNoEPu719cefjyzRs3
tOaxmMp4GIWeCw0lhik+enNkXaok/aNoCwjNan4BbjUp13MRZPaUrDCkX8PZ+YmoQZ59UzuCeT/M4/+TCfe2o/EdZ48ApS2m
dPu9GPCE6vHQZKtBewoax/7E/dGyt9/PS++pSBtcZDRRTloCau5AzU9ByfUrmHcEh16duxAACBJHD80NBi9fPf3rp7/s1T5+
Z/kHvHfijz91X+ACtiPBMQFWlIixikuEkzVnDQ5qRQCsPPPs6TOFMl4/twFIxm042Ijirs8dhU3DKBVMwyyB0FUqrq6sbG9v
F/VLiXwaFiOxuaK9FF0V+ICJYuVFoaximzaobREMr8EqYcYbfmQ3LVI1qgamIfW7kltGp1Q1OoSUcMAtl3ewbDWAO4Vj2QVV
WOuCWaRogBIsOPA6nNW1RQIadUHDTW6RCrZdEQW0DqoEK8F935PArXZWma2AsbcCy4AQKDsfhdwyyTIh2KFS1WPZ9GKN2Dew
Fdcjx5FcWQUTK1eAhjbkR1GTurCpj2XS92w+Fhg4FIkP2wuo0nF4oeLCpwACecNvCdqt21EQUwV7G1IEP0ovBBMAFFRjHEED
rk1tc2/TVbFl4ibvwrFlnjSGbB3+QBY5iaXNQ263lFU2cGJAZ0Vw6YK6sC1bODiAp8u5diYcyywVDbyl/VtGsQJsrA0llHas
yhowUvHYKmMvhrxCDSHtYJtuQcl0AdCr0HQn+Buvz35+69ru31ce+fbdsxeOUvyY95Xx1pna4OL63s71+fiFDwF2eL33+LH6
4NaP7+dgd9967+w8+4bOaUFev+/1nuhs7L59+bURBCQ7Y8kQcykl+T4luT4t6R+fttw3U5LnUlqpePo7KUkqnn4qnn4qnl4q
nl4qnl4qnjvnJ3eA/OQOkJ/8XcpP/gD5yaXyk0vlJ3+X8vOf659/AO15xGI=
`, 'base64'));

export function measurements(bytes = movie) {
  return {
    bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), frames: 45,
    width: 64, height: 48, duration_seconds: 3, capture_seconds: 2.9, interrupted: false, black_display: false,
  };
}

// Fake Harbor runs the returned snippet in a separate process.
export function writeCapture(receipt, bytes = movie) {
  return `
    writeFileSync(path.join(dir, 'desktop.mp4'), Buffer.from('${bytes.toString('base64')}', 'base64'));
    const receipt = ${JSON.stringify(receipt)};
    if (receipt) writeFileSync(path.join(dir, 'desktop.json'), JSON.stringify(receipt));
  `;
}
