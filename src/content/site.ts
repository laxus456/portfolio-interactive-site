// All page copy lives here. The 3D world (circuit, stations, camera) lives in src/scene/world.ts.

export const person = {
  name: 'Jan Benjamin Mesina',
  role: 'Full-stack engineer: Laravel, React, AWS and AI agents.',
};

export const nav = [
  { href: '#skills', label: 'Stack' },
  { href: '#request', label: 'How it runs' },
  { href: '#upgrades', label: 'Upgrades' },
  { href: '#agents', label: 'Agents' },
];

export const layers = [
  { name: 'Frontend', tech: ['React', 'Vue.js'], job: 'Admin screens and dashboards people use every day.' },
  { name: 'API', tech: ['Laravel 13', 'PHP 8.5', 'Passport (OAuth2)', 'REST APIs'], job: 'Authentication, business rules and the endpoints every screen calls.' },
  { name: 'Cloud', tech: ['AWS ECS', 'EC2', 'Lambda', 'API Gateway', 'CloudFront', 'S3', 'CloudWatch'], job: 'Containers on ECS, functions on Lambda, logs and alarms in CloudWatch.' },
  { name: 'Messaging', tech: ['SQS', 'SNS', 'SES', 'Postmark', 'Twilio (WhatsApp)'], job: 'Queues, email and WhatsApp delivery.' },
  { name: 'Data', tech: ['PostgreSQL', 'MySQL', 'IoT integration'], job: 'Databases, migrations, backups and IoT data feeds.' },
  { name: 'Platform', tech: ['Linux (Ubuntu)', 'Windows', 'Docker', 'Git', 'AWS CodeCommit', 'CodePipeline', 'CodeBuild · CodeDeploy'], job: 'Where the code is written, versioned and shipped.' },
];

export const upgrades = [
  { from: '7', to: '13', label: 'Laravel · four production apps' },
  { from: '7.2', to: '8.5', label: 'PHP · five production apps' },
  { from: 'EC2', to: 'ECS', label: 'Hosting · moving apps to containers' },
];

// No first person: the page speaks about the work, not as the author. One exception, at the user's request
// (2026-11-28): the contact heading reads "Contact me".
export const copy = {
  skills: { title: 'The stack', body: 'Full-stack work across six layers: the interface people use, the API behind it, the cloud it runs on, the messages it sends, the data it keeps and the platform it ships from.' },
  request: {
    title: 'How a request moves', body: 'One request, end to end, through services running in production.',
    // Read out in place of the 3D stations (keep in step with the station labels in scene/world.ts).
    steps: ['Laravel API on ECS', 'PostgreSQL', 'S3', 'Lambda resizes the image', 'CloudFront', 'Twilio for WhatsApp'],
  },
  upgrades: { title: 'Bringing systems forward', body: 'Old runtimes out, new ones in, on systems that stay in production.' },
  agents: {
    lead: 'Now exploring:', title: 'AI agents',
    body: 'A read-only AI assistant on AWS Bedrock AgentCore, currently a prototype. It answers questions by calling a Laravel API through an MCP tool behind API Gateway.',
  },
  contact: { title: 'Contact me', body: 'Say hello.' },
};

// Placeholders until Jan adds the real profile URLs: replace each href with the full profile link.
// No email address is shown on the page; messages arrive through the contact form (api/contact.ts).
export type ContactIcon = 'linkedin' | 'github';
export const contactLinks: { label: string; href: string; icon: ContactIcon }[] = [
  { label: 'LinkedIn', href: 'https://www.linkedin.com/in/jan-benjamin-mesina', icon: 'linkedin' },
  { label: 'GitHub', href: 'https://github.com/laxus456', icon: 'github' },
];
