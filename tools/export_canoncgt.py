"""CanonCGT (CVPR 2026) の「正規化 (canonicalize)」部分だけを ONNX に書き出す。

入力:  image [1, 3, 224, 224]  sRGB 0..1
出力:  lut   [17, 17, 17, 3]   添字は [b][g][r][ch] (colorlab.js の LUT と同じ並び)

使い方 (CanonCGT を clone した場所と重みを渡す):
  python tools/export_canoncgt.py --repo <work>/CanonCGT \
      --weights <work>/CanonCGT/pretrained/SSL_updated_251111.pth --out models/canoncgt_canon.onnx
"""
import argparse, os, sys
import numpy as np
import torch, torch.nn as nn, torch.nn.functional as F, yaml

p = argparse.ArgumentParser()
p.add_argument('--repo', required=True)
p.add_argument('--weights', required=True)
p.add_argument('--out', required=True)
p.add_argument('--yaml', default='configs/Stage3_SSL_training_Flickr2K_PPR10K_LSDIR.yaml')
a = p.parse_args()
sys.path.insert(0, a.repo)
from models.networks.Estimator.Estimator_modules import Embedding_Net, LookUpTable_Estimator  # noqa: E402

cfg = argparse.Namespace(**yaml.safe_load(open(os.path.join(a.repo, a.yaml))))


class Canon(nn.Module):
    def __init__(self):
        super().__init__()
        self.Embedding_Net = Embedding_Net(cfg)
        self.Canonicalizer = LookUpTable_Estimator(cfg)

    def forward(self, img):  # img は 224x224 に縮小済み
        style = F.normalize(self.Embedding_Net.net(img), dim=-1)
        tokens = self.Canonicalizer.feature_extractor(img, style)
        lut = self.Canonicalizer.generate_lut(self.Canonicalizer.identity[None], tokens, style)  # [1, 3, N(b), N(g), N(r)]
        return lut[0].permute(1, 2, 3, 0)


m = Canon()
sd = torch.load(a.weights, map_location='cpu')['model_state_dict']
missing, unexpected = m.load_state_dict(sd, strict=False)
missing = [k for k in missing if not k.endswith('identity')]
print('missing keys:', missing)
print('unexpected (not needed for canonicalize):', sorted({k.split('.')[0] for k in unexpected}))
assert not missing, 'weights do not cover the canonicalizer'
m.eval()

x = torch.rand(1, 3, 224, 224)
with torch.no_grad():
    ref = m(x).numpy()
os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
torch.onnx.export(m, x, a.out, input_names=['image'], output_names=['lut'], opset_version=17, dynamo=False)
import onnxruntime as ort  # noqa: E402
got = ort.InferenceSession(a.out, providers=['CPUExecutionProvider']).run(None, {'image': x.numpy()})[0]
print('onnx vs torch max abs diff:', float(np.abs(got - ref).max()), 'shape', got.shape, 'size MB', round(os.path.getsize(a.out) / 1e6, 2))
