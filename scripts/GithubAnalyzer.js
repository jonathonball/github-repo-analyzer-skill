class GitHubAnalyzer {
  static CONFIG = {
    ERROR_PREFIX: "[GITHUB_ANALYZER_ERROR]: ",
    MAX_FILE_BYTES: 50 * 1024,  // 50KB
    REQUEST_TIMEOUT_MS: 10000,   // 5 second timeout
    DEFAULT_BRANCHES: ['main', 'master', 'develop'],
    API_BASE_URL: 'https://api.github.com',
    RAW_CONTENT_BASE_URL: 'https://raw.githubusercontent.com',
    VALID_NAME_REGEX: /^[a-zA-Z0-9]+(-[a-zA-Z0-9]+)*$/
  };

  constructor(owner, repo) {
    if (!owner || !repo) {
      throw new Error(`${GitHubAnalyzer.CONFIG.ERROR_PREFIX}Owner and repository names are required`);
    }
    
    // Validate format: GitHub allows alphanumeric, hyphens, underscores, periods
    const validName = GitHubAnalyzer.CONFIG.VALID_NAME_REGEX;
    if (!validName.test(owner) || !validName.test(repo)) {
      throw new Error(`${GitHubAnalyzer.CONFIG.ERROR_PREFIX}Invalid owner or repository name format`);
    }
    
    this.owner = encodeURIComponent(owner);
    this.repo = encodeURIComponent(repo);
    this.baseUrl = `https://api.github.com/repos/${this.owner}/${this.repo}`;
    this.defaultBranch = null;
  }

  sanitizePath(path) {
    // Remove leading slashes to prevent absolute path attempts
    let clean = path.replace(/^\/+/, '');
    // Disallow directory traversal sequences
    if (clean.includes('..')) {
      throw new Error(`${GitHubAnalyzer.CONFIG.ERROR_PREFIX}Invalid file path: directory traversal not allowed`);
    }
    // Prevent double slashes which could be used for path manipulation
    if (clean.includes('//')) {
      throw new Error(`${GitHubAnalyzer.CONFIG.ERROR_PREFIX}Invalid file path: malformed path`);
    }
    return clean;
  }

  async fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), GitHubAnalyzer.CONFIG.REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(url, { ...options, signal: controller.signal, headers: { 'User-Agent': 'github-repo-analyzer-skill/1.2.0', ...options.headers } });
      clearTimeout(timeoutId);
      this.checkRateLimit(response);
      return response;
    } catch (error) {
      clearTimeout(timeoutId);
      if (error.name === 'AbortError') {
        throw new Error(`${GitHubAnalyzer.CONFIG.ERROR_PREFIX}Request timed out after ${GitHubAnalyzer.CONFIG.REQUEST_TIMEOUT_MS}ms`);
      }
      throw error;
    }
  }

  checkRateLimit(response) {
    if (!response.headers) return;
    
    const remaining = response.headers.get('X-RateLimit-Remaining');
    const reset = response.headers.get('X-RateLimit-Reset');

    if (response.status === 429) {
      const resetTime = reset ? new Date(parseInt(reset) * 1000).toISOString() : 'unknown time';
      throw new Error(`${GitHubAnalyzer.CONFIG.ERROR_PREFIX}GitHub API rate limit exceeded. Reset at ${resetTime}`);
    }

    if (remaining && parseInt(remaining) < 5) {
      console.warn(`Warning: Only ${remaining} GitHub API calls remaining`);
    }
  }

  async getDefaultBranch() {
    if (this.defaultBranch) return this.defaultBranch;
    
    try {
      const response = await this.fetchWithTimeout(`${this.baseUrl}`);
      if (response.ok) {
        const data = await response.json();
        this.defaultBranch = data.default_branch;
        return this.defaultBranch;
      }
    } catch (error) {
      console.warn('Failed to fetch default branch from GitHub API, falling back to "main"');
    }
    
    return 'main';
  }

  async getFileContent(path) {
    const sanitizedPath = this.sanitizePath(path);
    
    try {
      // Get the default branch to try
      const defaultBranch = await this.getDefaultBranch();
      const branchesToTry = [...GitHubAnalyzer.CONFIG.DEFAULT_BRANCHES];
      if (defaultBranch && !branchesToTry.includes(defaultBranch)) {
        branchesToTry.push(defaultBranch);
      }
      
      // Try each branch in order
      for (const branch of branchesToTry) {
        try {
          const response = await this.fetchWithTimeout(`https://raw.githubusercontent.com/${this.owner}/${this.repo}/${branch}/${sanitizedPath}`);
          if (response.ok) {
            return await this.processFileResponse(response, path);
          }
        } catch (error) {
          // Continue to next branch
        }
      }
      
      return `${GitHubAnalyzer.CONFIG.ERROR_PREFIX}Could not fetch ${path}. Verify the file exists.`;
    } catch (error) {
      return `${GitHubAnalyzer.CONFIG.ERROR_PREFIX}Failed to fetch ${path}: ${error.message}`;
    }
  }

  async processFileResponse(response, path) {
    const contentLength = response.headers.get('content-length');

    // Primary Check: Intercept via headers before downloading the body
    if (contentLength && parseInt(contentLength, 10) > GitHubAnalyzer.CONFIG.MAX_FILE_BYTES) {
      const sizeKB = Math.round(parseInt(contentLength, 10) / 1024);
      return `${GitHubAnalyzer.CONFIG.ERROR_PREFIX}File too large: I apologize, but \`${path}\` is too large (${sizeKB}KB) to safely analyze on a mobile device. I have discarded the file to preserve memory and context limits.`;
    }

    // Stream the response body to limit memory usage and enforce size limits
    const reader = response.body.getReader();
    let buffer = new Uint8Array(0);
    let totalSize = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        // Grow the buffer
        const newBuffer = new Uint8Array(buffer.length + value.length);
        newBuffer.set(buffer);
        newBuffer.set(value, buffer.length);
        buffer = newBuffer;
        totalSize = buffer.length;

        // Check size limit during streaming
        if (totalSize > GitHubAnalyzer.CONFIG.MAX_FILE_BYTES) {
          await reader.cancel(); // Abort the stream to save bandwidth
          const sizeKB = Math.round(totalSize / 1024);
          return `${GitHubAnalyzer.CONFIG.ERROR_PREFIX}File too large: I apologize, but \`${path}\` is too large (${sizeKB}KB) to safely analyze on a mobile device. I have discarded the file to preserve memory and context limits.`;
        }
      }
    } finally {
      reader.releaseLock(); // Ensure the reader is released
    }

    // Decode the buffer to a string
    const content = new TextDecoder('utf-8').decode(buffer);
    return content;
  }

  // Mode 1: The Overview
  async analyzeRoot() {
    try {
      const response = await this.fetchWithTimeout(`${this.baseUrl}/contents`);
      if (!response.ok) {
        throw new Error(`${GitHubAnalyzer.CONFIG.ERROR_PREFIX}Failed to fetch repo root: ${response.status} ${response.statusText}`);
      }
      
      const rootItems = await response.json();
      const files = rootItems.map(item => `- ${item.type}: ${item.path}`).join('\n');
      
      return `Repository Root Structure for ${decodeURIComponent(this.owner)}/${decodeURIComponent(this.repo)}:\n${files}\n\nAsk me to read specific files for more details.`;
    } catch (error) {
      throw new Error(`${GitHubAnalyzer.CONFIG.ERROR_PREFIX}Failed to analyze repository root: ${error.message}`);
    }
  }

  // Mode 2: The Deep Dive
  async deepDive(filePath) {
    const content = await this.getFileContent(filePath);
    
    // If the file was too large or failed to load, pass the error string back
    if (content.startsWith(GitHubAnalyzer.CONFIG.ERROR_PREFIX)) {
        return content;
    }
    
    return `--- Contents of ${filePath} ---\n${content}`;
  }
}

// Entry point for the AI Edge Gallery execution
async function runSkill(params) {
  const { owner, repo, target_file } = params;
  
  if (!owner || !repo) {
    return `${GitHubAnalyzer.CONFIG.ERROR_PREFIX}Missing owner or repository name.`;
  }

  const analyzer = new GitHubAnalyzer(owner, repo);
  
  try {
      // Route the execution based on the parameters provided by the LLM
      if (target_file) {
          return await analyzer.deepDive(target_file);
      } else {
          return await analyzer.analyzeRoot();
      }
  } catch (error) {
    const msg = error.message;
    if (msg.startsWith(GitHubAnalyzer.CONFIG.ERROR_PREFIX)) {
      return msg;
    } else {
      return `${GitHubAnalyzer.CONFIG.ERROR_PREFIX}Analysis failed: ${msg}`;
    }
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { GitHubAnalyzer, runSkill };
}