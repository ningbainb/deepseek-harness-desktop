export const documentIngestMessages = {
  en: {
    approveWeb: (origin: string) => `Allow the document reader to retrieve a webpage from ${origin} and follow public redirects?`,
    approveIndex: (path: string) => `Add ${path} to this workspace's local knowledge index?`,
    approveVision: (path: string, pages: string, origin: string) => `Send images of PDF pages ${pages} from ${path} to ${origin} for vision transcription? All visible page content will be sent.`,
  },
  zh: {
    approveWeb: (origin: string) => `允许文档阅读器从 ${origin} 获取网页并跟随公网重定向吗？`,
    approveIndex: (path: string) => `将 ${path} 加入当前工作区的本地知识库吗？`,
    approveVision: (path: string, pages: string, origin: string) => `允许将 ${path} 的 PDF 第 ${pages} 页发送到 ${origin} 进行视觉转写吗？所选页面上的全部可见内容都会发送。`,
  },
}
