/**
 * Anthropic Models 兼容响应。模型清单是本地静态能力表，不向上游发请求；
 * 各网关只把已经确认可用的模型 ID 交到这里。
 */
export function anthropicModelList(models) {
  return {
    data: models.map((id) => ({ id, type: 'model', display_name: id })),
    has_more: false,
  };
}

export function sendAnthropicModelList(res, models) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(anthropicModelList(models)));
  return true;
}
