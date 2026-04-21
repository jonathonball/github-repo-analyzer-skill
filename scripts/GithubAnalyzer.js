class GitHubAnalyzer {
  static ERROR_PREFIX = "[GITHUB_ANALYZER_ERROR]: ";

  constructor(owner, repo) {
    if (!owner || !repo) {
      throw new Error('Owner and repository names are required');
    }
    
    // Validate format: GitHub allows alphanumeric, hyphens, underscores, periods
    const validName = /^[a-zA-Z0-9._-]+$/;
    if (!validName.test(owner) || !validName.test(repo)) {
      throw new Error('Invalid owner or repository name format');
    }
    
    this.owner = encodeURIComponent(owner);
    this.repo = encodeURIComponent(repo);
    this.baseUrl = `https://api.github.com/repos/${this.owner}/${this.repo}`;
  }

  sanitizePath(path) {
    // Remove leading slashes to prevent absolute path attempts
    let clean = path.replace(/^\/+/, '');
    // Disallow directory traversal sequences
    if (clean.includes('..')) {
      throw new Error('Invalid file path: directory traversal not allowed');
    }
    // Prevent double slashes which could be used for path manipulation
    if (clean.includes('//')) {
      throw new Error('Invalid file path: malformed path');
    }
    return clean;
  }

  async getFileContent(path) {
    const sanitizedPath = this.sanitizePath(path);
    
    // Attempt to fetch from 'main' branch first
    let response = await fetch(`https://raw.githubusercontent.com/${this.owner}/${this.repo}/main/${sanitizedPath}`);
    
    if (!response.ok) {
        // Fallback to 'master' branch if 'main' 404s
        response = await fetch(`https://raw.githubusercontent.com/${this.owner}/${this.repo}/master/${sanitizedPath}`);
        if (!response.ok) {
             return `${GitHubAnalyzer.ERROR_PREFIX}Could not fetch ${path}. Verify the file exists.`;
        }
    }

    return await this.processFileResponse(response, path);
  }

  async processFileResponse(response, path) {
    // ~50KB is a safe ceiling for a mobile LLM context window
    const MAX_BYTES = 50000; 
    const contentLength = response.headers.get('content-length');

    // Primary Check: Intercept via headers before downloading the body
    if (contentLength && parseInt(contentLength, 10) > MAX_BYTES) {
      const sizeKB = Math.round(parseInt(contentLength, 10) / 1024);
      return `${GitHubAnalyzer.ERROR_PREFIX}File too large: I apologize, but \`${path}\` is too large (${sizeKB}KB) to safely analyze on a mobile device. I have discarded the file to preserve memory and context limits.`;
    }

    const content = await response.text();

    // Secondary Check: Fallback just in case the server omitted the content-length header
    if (content.length > MAX_BYTES) {
      const sizeKB = Math.round(content.length / 1024);
      return `${GitHubAnalyzer.ERROR_PREFIX}File too large: I apologize, but \`${path}\` is too large (${sizeKB}KB) to safely analyze on a mobile device. I have discarded the file to preserve memory and context limits.`;
    }

    return content;
  }

  // Mode 1: The Overview
  async analyzeRoot() {
    const response = await fetch(`${this.baseUrl}/contents`);
    if (!response.ok) throw new Error(`Failed to fetch repo root: ${response.statusText}`);
    
    const rootItems = await response.json();
    const files = rootItems.map(item => `- ${item.type}: ${item.path}`).join('\n');
    
    return `Repository Root Structure for ${this.owner}/${this.repo}:\n${files}\n\nAsk me to read specific files for more details.`;
  }

  // Mode 2: The Deep Dive
  async deepDive(filePath) {
    const content = await this.getFileContent(filePath);
    
    // If the file was too large or failed to load, pass the error string back
    if (content.startsWith(GitHubAnalyzer.ERROR_PREFIX)) {
        return content;
    }
    
    return `--- Contents of ${filePath} ---\n${content}`;
  }
}

// Entry point for the AI Edge Gallery execution
async function runSkill(params) {
  const { owner, repo, target_file } = params;
  
  if (!owner || !repo) {
    return `${GitHubAnalyzer.ERROR_PREFIX}Missing owner or repository name.`;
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
      return `${GitHubAnalyzer.ERROR_PREFIX}Analysis failed: ${error.message}`;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { GitHubAnalyzer, runSkill };
}